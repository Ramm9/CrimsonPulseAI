from datetime import timedelta
import hashlib
import hmac
import logging
import math
import secrets
import smtplib
import time
from django.apps import apps
from django.conf import settings
from django.contrib.auth.hashers import check_password, make_password
from django.contrib.auth.password_validation import validate_password
from django.core.cache import cache
from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.mail import get_connection, send_mail
from django.db import DatabaseError, transaction
from django.utils import timezone
from django.utils.html import escape
from rest_framework import serializers, status
from rest_framework.exceptions import APIException
from rest_framework_simplejwt.tokens import RefreshToken
from apps.accounts.models import PasswordResetOTP, User
from apps.organizations.models import Organization, OrganizationMembership
from common.constants import ROLE_OWNER
from common.exceptions import NotFoundError

logger = logging.getLogger(__name__)


class PasswordResetRateLimitError(APIException):
    status_code = status.HTTP_429_TOO_MANY_REQUESTS
    default_detail = 'Too many password reset requests. Please try again later.'
    default_code = 'rate_limited'


class PasswordResetVerificationError(APIException):
    status_code = status.HTTP_400_BAD_REQUEST
    default_detail = 'Invalid or expired verification code.'
    default_code = 'invalid_otp'


class PasswordResetEmailDeliveryError(APIException):
    status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    default_detail = 'Password reset email delivery is currently unavailable.'
    default_code = 'email_delivery_error'


class PasswordResetServiceUnavailableError(APIException):
    status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    default_detail = 'Password reset service is temporarily unavailable. Please try again later.'
    default_code = 'service_unavailable'


@transaction.atomic
def register_user(name: str, email: str, password: str, organization_name: str = '') -> dict:
    """
    Registers a new user, creates their primary organization and membership,
    and returns authenticated user data and JWT tokens.
    """
    email = email.strip().lower()
    user = User.objects.create_user(
        email=email,
        password=password,
        name=name,
        role=ROLE_OWNER,
    )

    # Determine organization name
    org_name = organization_name.strip() if organization_name and organization_name.strip() else f"{name}'s Workspace"
    organization = Organization.objects.create(
        name=org_name,
        created_by=user,
        plan='pro',
    )

    # Assign user as Owner of the organization
    OrganizationMembership.objects.create(
        organization=organization,
        user=user,
        role=ROLE_OWNER,
    )

    # Issue JWT tokens
    refresh = RefreshToken.for_user(user)

    return {
        'user': user,
        'organization': organization,
        'tokens': {
            'refresh': str(refresh),
            'access': str(refresh.access_token),
        },
    }


def _get_otp_expiry_minutes() -> int:
    raw = int(getattr(settings, 'PASSWORD_RESET_OTP_EXPIRY_MINUTES', 10) or 10)
    return max(5, min(10, raw))


def _get_cooldown_seconds() -> int:
    return max(1, int(getattr(settings, 'PASSWORD_RESET_OTP_COOLDOWN_SECONDS', 60) or 60))


def _get_max_attempts() -> int:
    return max(1, int(getattr(settings, 'PASSWORD_RESET_OTP_MAX_ATTEMPTS', 5) or 5))


def _get_max_requests_per_hour() -> int:
    return max(1, int(getattr(settings, 'PASSWORD_RESET_OTP_MAX_REQUESTS_PER_HOUR', 5) or 5))


def _get_reset_token_expiry_minutes() -> int:
    raw = int(getattr(settings, 'PASSWORD_RESET_TOKEN_EXPIRY_MINUTES', 10) or 10)
    return max(5, min(15, raw))


def _normalize_email(email: str) -> str:
    return (email or '').strip().lower()


def _email_digest(email: str) -> str:
    return hashlib.sha256(_normalize_email(email).encode('utf-8')).hexdigest()


def _hash_token(raw_token: str) -> str:
    return hashlib.sha256((raw_token or '').encode('utf-8')).hexdigest()


def _ensure_smtp_configured() -> None:
    backend = str(getattr(settings, 'EMAIL_BACKEND', '') or '').lower()
    if 'smtp' in backend:
        host_user = str(getattr(settings, 'EMAIL_HOST_USER', '') or '').strip()
        host_password = str(getattr(settings, 'EMAIL_HOST_PASSWORD', '') or '').strip()
        if not host_user or not host_password:
            logger.warning(
                'Password reset email requested while SMTP backend lacks EMAIL_HOST_USER or EMAIL_HOST_PASSWORD.'
            )
            raise PasswordResetEmailDeliveryError(
                'Email delivery service is not configured. Please set Gmail SMTP credentials in environment variables.'
            )
        if bool(getattr(settings, 'EMAIL_USE_TLS', False)) and bool(getattr(settings, 'EMAIL_USE_SSL', False)):
            logger.warning('Invalid SMTP configuration: both EMAIL_USE_TLS and EMAIL_USE_SSL are True.')
            raise PasswordResetEmailDeliveryError(
                'Email server configuration is invalid (TLS and SSL cannot both be enabled).'
            )


def _clear_email_rate_caches(email_digest: str) -> None:
    cache.delete(f'cp:pwd_reset:verify:{email_digest}')


def _send_password_reset_otp_email(*, recipient_email: str, recipient_name: str, raw_otp: str, expiry_minutes: int) -> None:
    subject = 'CrimsonPulse AI — Password Reset Verification Code'
    display_name = (recipient_name or '').strip() or 'there'
    from_email = (
        str(getattr(settings, 'DEFAULT_FROM_EMAIL', '') or '').strip()
        or str(getattr(settings, 'EMAIL_HOST_USER', '') or '').strip()
        or 'noreply@crimsonpulse.local'
    )

    text_body = (
        f"Hi {display_name},\n\n"
        f"Use the 6-digit verification code below to reset your CrimsonPulse AI password:\n\n"
        f"    {raw_otp}\n\n"
        f"This code expires in {expiry_minutes} minutes and can only be verified once.\n"
        f"If you did not request a password reset, you can safely ignore this email.\n\n"
        f"— CrimsonPulse AI Security"
    )
    html_body = (
        f"<div style=\"font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;"
        f"background:#0f1117;color:#f3f4f6;border-radius:12px;border:1px solid #262936;\">"
        f"<h2 style=\"margin:0 0 12px;color:#ffffff;\">CrimsonPulse AI</h2>"
        f"<p style=\"margin:0 0 16px;color:#d1d5db;line-height:1.5;\">Hi {escape(display_name)},</p>"
        f"<p style=\"margin:0 0 16px;color:#d1d5db;line-height:1.5;\">"
        f"Use the verification code below to reset your password:</p>"
        f"<div style=\"margin:20px 0;padding:16px;text-align:center;background:#181b25;"
        f"border:1px solid #e63946;border-radius:8px;font-size:28px;font-weight:700;"
        f"letter-spacing:8px;color:#ffffff;\">{raw_otp}</div>"
        f"<p style=\"margin:0 0 12px;color:#9ca3af;font-size:13px;line-height:1.5;\">"
        f"This code expires in <strong>{expiry_minutes} minutes</strong> and can only be used once.</p>"
        f"<p style=\"margin:0;color:#9ca3af;font-size:12px;line-height:1.5;\">"
        f"If you did not request this password reset, you can safely ignore this email.</p>"
        f"</div>"
    )

    recipient = (recipient_email or '').strip()
    backend_name = str(getattr(settings, 'EMAIL_BACKEND', '') or '').lower()
    if 'smtp' not in backend_name:
        sent_count = send_mail(
            subject=subject,
            message=text_body,
            from_email=from_email,
            recipient_list=[recipient],
            fail_silently=False,
            html_message=html_body,
        )
        if sent_count < 1:
            raise PasswordResetEmailDeliveryError(
                'Unable to send verification email at this time. Please try again later.'
            )
        return

    primary_host = str(getattr(settings, 'EMAIL_HOST', 'smtp.gmail.com') or 'smtp.gmail.com').strip()
    primary_port = int(getattr(settings, 'EMAIL_PORT', 587) or 587)
    primary_ssl = bool(getattr(settings, 'EMAIL_USE_SSL', False))
    primary_tls = False if primary_ssl else bool(getattr(settings, 'EMAIL_USE_TLS', True))
    timeout_val = float(getattr(settings, 'EMAIL_TIMEOUT', 10) or 10)

    is_gmail_host = primary_host.lower() in ('smtp.gmail.com', 'smtp.googlemail.com')
    if is_gmail_host:
        alt_cfg = (
            {'port': 587, 'use_ssl': False, 'use_tls': True}
            if (primary_port == 465 or primary_ssl)
            else {'port': 465, 'use_ssl': True, 'use_tls': False}
        )
        primary_cfg = {'port': primary_port, 'use_ssl': primary_ssl, 'use_tls': primary_tls}
        attempt_plan = [None, alt_cfg, primary_cfg, alt_cfg, primary_cfg]
    else:
        primary_cfg = {'port': primary_port, 'use_ssl': primary_ssl, 'use_tls': primary_tls}
        attempt_plan = [None, primary_cfg, primary_cfg]

    transient_errors = (
        ConnectionError,
        TimeoutError,
        OSError,
        smtplib.SMTPConnectError,
        smtplib.SMTPServerDisconnected,
        smtplib.SMTPHeloError,
    )
    non_retryable_errors = (
        smtplib.SMTPAuthenticationError,
        smtplib.SMTPRecipientsRefused,
        smtplib.SMTPSenderRefused,
        ValueError,
    )

    last_exc: Exception | None = None
    for idx, cfg in enumerate(attempt_plan, start=1):
        try:
            conn = (
                None
                if cfg is None
                else get_connection(
                    host=primary_host,
                    port=cfg['port'],
                    use_ssl=cfg['use_ssl'],
                    use_tls=cfg['use_tls'],
                    timeout=timeout_val,
                    fail_silently=False,
                )
            )
            sent_count = send_mail(
                subject=subject,
                message=text_body,
                from_email=from_email,
                recipient_list=[recipient],
                connection=conn,
                fail_silently=False,
                html_message=html_body,
            )
            if sent_count >= 1:
                return
            last_exc = PasswordResetEmailDeliveryError(
                'Unable to send verification email at this time. Please try again later.'
            )
        except non_retryable_errors:
            raise
        except transient_errors as exc:
            last_exc = exc
            if idx < len(attempt_plan):
                logger.warning(
                    'Transient SMTP error on attempt %d (%s); retrying.',
                    idx,
                    exc.__class__.__name__,
                )
                time.sleep(0.25 * idx)
            else:
                raise

    if last_exc is not None:
        raise last_exc


def revoke_all_user_refresh_tokens(user: User) -> int:
    """Blacklists all outstanding SimpleJWT refresh tokens belonging to `user`."""
    if not apps.is_installed('rest_framework_simplejwt.token_blacklist'):
        return 0
    from rest_framework_simplejwt.token_blacklist.models import BlacklistedToken, OutstandingToken

    revoked = 0
    for outstanding in OutstandingToken.objects.filter(user=user):
        _, created = BlacklistedToken.objects.get_or_create(token=outstanding)
        if created:
            revoked += 1
    return revoked


def request_password_reset_otp(email: str) -> dict:
    """
    Verifies that the provided email belongs to an active registered account, then generates
    a secure hashed 6-digit OTP and dispatches it via Django SMTP while enforcing cooldowns.
    """
    normalized_email = _normalize_email(email)
    email_digest = _email_digest(normalized_email)
    now = timezone.now()
    cooldown = _get_cooldown_seconds()
    expiry_minutes = _get_otp_expiry_minutes()
    max_attempts = _get_max_attempts()
    max_per_hour = _get_max_requests_per_hour()

    try:
        user = User.objects.filter(email__iexact=normalized_email).first()
        if user is None:
            raise NotFoundError('No account found with this email address.')
        if not user.is_active:
            raise PasswordResetVerificationError(
                'This account has been disabled. Please contact support.'
            )

        _ensure_smtp_configured()

        recent_otps = PasswordResetOTP.objects.filter(
            user=user,
            created_at__gte=now - timedelta(hours=1),
        ).order_by('-created_at')

        latest_otp = recent_otps.first()
        if latest_otp is not None:
            elapsed = (now - latest_otp.created_at).total_seconds()
            if 0 <= elapsed < cooldown:
                wait_seconds = max(1, int(math.ceil(cooldown - elapsed)))
                raise PasswordResetRateLimitError(
                    f'Please wait {wait_seconds} seconds before requesting another verification code.'
                )

        if recent_otps.count() >= max_per_hour:
            raise PasswordResetRateLimitError(
                'Too many verification code requests. Please try again later.'
            )

        raw_otp = f"{secrets.randbelow(1_000_000):06d}"
        otp_hash = make_password(raw_otp)

        with transaction.atomic():
            PasswordResetOTP.objects.filter(user=user, is_used=False).update(
                is_used=True,
                used_at=now,
            )
            otp_record = PasswordResetOTP.objects.create(
                user=user,
                email=normalized_email,
                otp_hash=otp_hash,
                max_attempts=max_attempts,
                expires_at=now + timedelta(minutes=expiry_minutes),
            )
    except DatabaseError as exc:
        logger.error('Password reset OTP database error during request (%s).', exc.__class__.__name__)
        raise PasswordResetServiceUnavailableError(
            'Password reset service is temporarily unavailable. Please verify database migrations and try again.'
        )

    try:
        _send_password_reset_otp_email(
            recipient_email=user.email,
            recipient_name=user.name,
            raw_otp=raw_otp,
            expiry_minutes=expiry_minutes,
        )
    except Exception as exc:
        try:
            otp_record.delete()
        except Exception:
            pass
        logger.error(
            'Password reset OTP email dispatch failed for user_id=%s (%s).',
            user.id,
            exc.__class__.__name__,
        )
        raise PasswordResetEmailDeliveryError(
            'Unable to send verification email at this time. Please check email server settings or try again later.'
        )

    cache.delete(f'cp:pwd_reset:verify:{email_digest}')
    return {
        'message': 'A 6-digit verification code has been sent to your email address.',
        'cooldownSeconds': cooldown,
        'expiresInMinutes': expiry_minutes,
    }


def verify_password_reset_otp(email: str, raw_otp: str) -> dict:
    """
    Verifies a 6-digit OTP once against its stored hash, enforcing expiration,
    maximum attempts, and single-use replay protection.
    """
    normalized_email = _normalize_email(email)
    candidate_otp = (raw_otp or '').strip()
    now = timezone.now()

    error_to_raise = None
    result_payload = None

    try:
        user = User.objects.filter(email__iexact=normalized_email, is_active=True).first()
        if user is None:
            raise NotFoundError('No account found with this email address.')

        with transaction.atomic():
            latest_record = (
                PasswordResetOTP.objects.select_for_update()
                .filter(user=user)
                .order_by('-created_at')
                .first()
            )
            if latest_record is None or latest_record.verified_at is not None:
                error_to_raise = PasswordResetVerificationError('Invalid or expired verification code.')
            elif latest_record.attempts >= latest_record.max_attempts:
                error_to_raise = PasswordResetRateLimitError(
                    'Maximum verification attempts exceeded. Please request a new verification code.'
                )
            elif latest_record.is_used or latest_record.expires_at <= now:
                error_to_raise = PasswordResetVerificationError('Invalid or expired verification code.')
            elif not latest_record.otp_hash or not check_password(candidate_otp, latest_record.otp_hash):
                latest_record.attempts += 1
                if latest_record.attempts >= latest_record.max_attempts:
                    latest_record.is_used = True
                    latest_record.used_at = now
                    latest_record.save(update_fields=['attempts', 'is_used', 'used_at', 'updated_at'])
                    error_to_raise = PasswordResetRateLimitError(
                        'Maximum verification attempts exceeded. Please request a new verification code.'
                    )
                else:
                    latest_record.save(update_fields=['attempts', 'updated_at'])
                    error_to_raise = PasswordResetVerificationError('Invalid or expired verification code.')
            else:
                raw_reset_token = secrets.token_urlsafe(32)
                latest_record.verified_at = now
                latest_record.reset_token_hash = _hash_token(raw_reset_token)
                latest_record.reset_expires_at = now + timedelta(minutes=_get_reset_token_expiry_minutes())
                latest_record.otp_hash = ''
                latest_record.save(
                    update_fields=[
                        'verified_at',
                        'reset_token_hash',
                        'reset_expires_at',
                        'otp_hash',
                        'updated_at',
                    ]
                )
                result_payload = {
                    'verified': True,
                    'reset_token': raw_reset_token,
                    'message': 'Verification code confirmed. You may now set a new password.',
                }
    except DatabaseError as exc:
        logger.error('Password reset OTP database error during verification (%s).', exc.__class__.__name__)
        raise PasswordResetServiceUnavailableError(
            'Password reset service is temporarily unavailable. Please verify database migrations and try again.'
        )

    if error_to_raise is not None:
        raise error_to_raise

    return result_payload


def reset_password_with_otp(
    *,
    email: str,
    reset_token: str,
    new_password: str,
    confirm_password: str,
) -> dict:
    """
    Validates password strength, confirms single-use verified reset proof, updates the
    user's password, consumes the reset record, and revokes existing refresh tokens.
    """
    if new_password != confirm_password:
        raise serializers.ValidationError({'confirm_password': ['Passwords do not match.']})

    normalized_email = _normalize_email(email)
    token_hash = _hash_token((reset_token or '').strip())
    now = timezone.now()

    try:
        with transaction.atomic():
            user = User.objects.select_for_update().filter(email__iexact=normalized_email, is_active=True).first()
            if user is None:
                raise PasswordResetVerificationError(
                    'Invalid or expired password reset session. Please verify a new code.'
                )

            otp_record = (
                PasswordResetOTP.objects.select_for_update()
                .filter(user=user, is_used=False, verified_at__isnull=False)
                .order_by('-verified_at')
                .first()
            )
            if (
                otp_record is None
                or otp_record.reset_expires_at is None
                or otp_record.reset_expires_at <= now
                or not otp_record.reset_token_hash
                or not hmac.compare_digest(token_hash, otp_record.reset_token_hash)
            ):
                raise PasswordResetVerificationError(
                    'Invalid or expired password reset session. Please verify a new code.'
                )

            try:
                validate_password(new_password, user=user)
            except DjangoValidationError as exc:
                raise serializers.ValidationError({'new_password': list(exc.messages)})

            user.set_password(new_password)
            user.save(update_fields=['password', 'updated_at'])

            otp_record.is_used = True
            otp_record.used_at = now
            otp_record.reset_token_hash = ''
            otp_record.save(update_fields=['is_used', 'used_at', 'reset_token_hash', 'updated_at'])

            PasswordResetOTP.objects.filter(user=user, is_used=False).update(
                is_used=True,
                used_at=now,
            )
            revoke_all_user_refresh_tokens(user)
    except DatabaseError as exc:
        logger.error('Password reset database error during reset (%s).', exc.__class__.__name__)
        raise PasswordResetServiceUnavailableError(
            'Password reset service is temporarily unavailable. Please try again later.'
        )

    _clear_email_rate_caches(_email_digest(normalized_email))
    return {
        'status': 'success',
        'message': 'Password reset successfully. You can now sign in with your new password.',
    }


