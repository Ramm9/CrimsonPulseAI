from rest_framework import status, permissions
from rest_framework.authentication import BaseAuthentication
from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework_simplejwt.tokens import RefreshToken
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.views import TokenRefreshView
from drf_spectacular.utils import extend_schema, OpenApiResponse
from apps.accounts.serializers import (
    UserSerializer,
    RegisterSerializer,
    LoginSerializer,
    ChangePasswordSerializer,
    ForgotPasswordRequestSerializer,
    ForgotPasswordVerifyOTPSerializer,
    ForgotPasswordResetSerializer,
)
from apps.accounts.services import (
    register_user,
    request_password_reset_otp,
    verify_password_reset_otp,
    reset_password_with_otp,
)


class PublicBearerAuthentication(BaseAuthentication):
    """
    Ignores incoming Authorization headers on public endpoints while retaining
    a Bearer challenge header so invalid-credential errors return HTTP 401.
    """

    def authenticate(self, request):
        return None

    def authenticate_header(self, request):
        return 'Bearer realm="api"'


class RegisterView(APIView):
    """Register a new user and create their default organization."""
    authentication_classes = [PublicBearerAuthentication]
    permission_classes = [permissions.AllowAny]

    @extend_schema(
        request=RegisterSerializer,
        responses={
            201: OpenApiResponse(description="User and Organization created successfully."),
            400: OpenApiResponse(description="Validation error."),
        },
    )
    def post(self, request):
        serializer = RegisterSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        data = serializer.validated_data
        result = register_user(
            name=data['name'],
            email=data['email'],
            password=data['password'],
            organization_name=data.get('organization_name', ''),
        )

        user_data = UserSerializer(result['user']).data
        org_data = {
            'id': result['organization'].id,
            'name': result['organization'].name,
            'slug': result['organization'].slug,
            'plan': result['organization'].plan,
        }

        return Response(
            {
                'user': user_data,
                'organization': org_data,
                'token': result['tokens']['access'],
                'tokens': result['tokens'],
            },
            status=status.HTTP_201_CREATED,
        )

class LoginView(APIView):
    """Authenticate with email and password, returning JWT tokens and user profile."""
    authentication_classes = [PublicBearerAuthentication]
    permission_classes = [permissions.AllowAny]

    @extend_schema(
        request=LoginSerializer,
        responses={
            200: OpenApiResponse(description="Login successful."),
            400: OpenApiResponse(description="Invalid credentials."),
        },
    )
    def post(self, request):
        serializer = LoginSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        user = serializer.validated_data['user']
        refresh = RefreshToken.for_user(user)

        user_data = UserSerializer(user).data
        tokens = {
            'refresh': str(refresh),
            'access': str(refresh.access_token),
        }

        return Response(
            {
                'user': user_data,
                'token': tokens['access'],
                'tokens': tokens,
            },
            status=status.HTTP_200_OK,
        )

class CurrentUserView(APIView):
    """Retrieve or update currently authenticated user profile."""
    permission_classes = [permissions.IsAuthenticated]

    @extend_schema(responses={200: UserSerializer})
    def get(self, request):
        serializer = UserSerializer(request.user)
        return Response(serializer.data, status=status.HTTP_200_OK)

    @extend_schema(request=UserSerializer, responses={200: UserSerializer})
    def patch(self, request):
        serializer = UserSerializer(request.user, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data, status=status.HTTP_200_OK)

class ChangePasswordView(APIView):
    """Change password for authenticated user."""
    permission_classes = [permissions.IsAuthenticated]

    @extend_schema(request=ChangePasswordSerializer)
    def post(self, request):
        serializer = ChangePasswordSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        user = request.user
        if not user.check_password(serializer.validated_data['old_password']):
            return Response(
                {'error': True, 'message': 'Incorrect current password.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        user.set_password(serializer.validated_data['new_password'])
        user.save()

        return Response(
            {'status': 'success', 'message': 'Password changed successfully.'},
            status=status.HTTP_200_OK,
        )

class LogoutView(APIView):
    """
    Invalidates the active user session by blacklisting the provided refresh token.
    Accepts: { 'refresh': '<refresh_token>' }
    """
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        refresh_token = request.data.get('refresh') if isinstance(request.data, dict) else None
        if not refresh_token:
            return Response(
                {'error': True, 'message': 'Refresh token is required for logout.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            token = RefreshToken(refresh_token)
            token.blacklist()
            return Response(
                {'status': 'success', 'message': 'Successfully logged out and session revoked.'},
                status=status.HTTP_200_OK,
            )
        except TokenError as e:
            return Response(
                {'error': True, 'message': f'Invalid or already blacklisted token: {str(e)}'},
                status=status.HTTP_400_BAD_REQUEST,
            )


class ForgotPasswordRequestOTPView(APIView):
    """Verify registered email exists in the database and dispatch a 6-digit OTP."""
    authentication_classes = [PublicBearerAuthentication]
    permission_classes = [permissions.AllowAny]

    @extend_schema(
        request=ForgotPasswordRequestSerializer,
        responses={
            200: OpenApiResponse(description="Verification code sent to registered email address."),
            404: OpenApiResponse(description="Email address does not exist in database."),
            429: OpenApiResponse(description="Resend cooldown or hourly limit exceeded."),
        },
    )
    def post(self, request):
        serializer = ForgotPasswordRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        result = request_password_reset_otp(serializer.validated_data['email'])
        return Response(result, status=status.HTTP_200_OK)


class ForgotPasswordVerifyOTPView(APIView):
    """Verify a 6-digit password reset OTP once and issue a single-use reset proof token."""
    authentication_classes = [PublicBearerAuthentication]
    permission_classes = [permissions.AllowAny]

    @extend_schema(
        request=ForgotPasswordVerifyOTPSerializer,
        responses={
            200: OpenApiResponse(description="OTP verified; returns single-use reset_token."),
            400: OpenApiResponse(description="Invalid or expired verification code."),
            429: OpenApiResponse(description="Maximum verification attempts exceeded."),
        },
    )
    def post(self, request):
        serializer = ForgotPasswordVerifyOTPSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        result = verify_password_reset_otp(
            email=serializer.validated_data['email'],
            raw_otp=serializer.validated_data['otp'],
        )
        return Response(result, status=status.HTTP_200_OK)


class ForgotPasswordResetPasswordView(APIView):
    """Reset account password using a verified reset_token and revoke existing refresh tokens."""
    authentication_classes = [PublicBearerAuthentication]
    permission_classes = [permissions.AllowAny]

    @extend_schema(
        request=ForgotPasswordResetSerializer,
        responses={
            200: OpenApiResponse(description="Password reset successfully and existing sessions invalidated."),
            400: OpenApiResponse(description="Invalid reset proof or weak password."),
        },
    )
    def post(self, request):
        serializer = ForgotPasswordResetSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        result = reset_password_with_otp(
            email=serializer.validated_data['email'],
            reset_token=serializer.validated_data['reset_token'],
            new_password=serializer.validated_data['new_password'],
            confirm_password=serializer.validated_data['confirm_password'],
        )
        return Response(result, status=status.HTTP_200_OK)


