import logging
import re
from datetime import timedelta
import smtplib
from unittest.mock import patch
import pytest
from django.contrib.auth import get_user_model
from django.core import mail
from django.core.cache import cache
from django.db import ProgrammingError
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import PasswordResetOTP
from apps.accounts.services import _get_otp_expiry_minutes

User = get_user_model()

REQUEST_OTP_URL = '/api/v1/auth/forgot-password/request-otp/'
VERIFY_OTP_URL = '/api/v1/auth/forgot-password/verify-otp/'
RESET_PASSWORD_URL = '/api/v1/auth/forgot-password/reset-password/'
CHANGE_PASSWORD_URL = '/api/v1/auth/change-password/'
LOGIN_URL = '/api/v1/auth/login/'
REFRESH_URL = '/api/v1/auth/refresh/'


@pytest.fixture(autouse=True)
def configure_test_email_and_cache(settings):
    settings.EMAIL_BACKEND = 'django.core.mail.backends.locmem.EmailBackend'
    mail.outbox.clear()
    cache.clear()
    yield
    mail.outbox.clear()
    cache.clear()


@pytest.fixture
def api():
    return APIClient()


@pytest.fixture
def active_user(db):
    return User.objects.create_user(
        email='sre.lead@crimsonpulse.io',
        password='InitialStrongPass!2026',
        name='SRE Lead',
    )


def _extract_otp_from_email(email_message) -> str:
    match = re.search(r'\b(\d{6})\b', email_message.body)
    assert match is not None, f'Expected 6-digit OTP in email body: {email_message.body}'
    return match.group(1)


@pytest.mark.django_db
class TestForgotPasswordEmailOTP:
    def test_request_otp_sends_email_stores_hash_and_never_exposes_secret(self, api, active_user, caplog):
        caplog.set_level(logging.DEBUG)

        res = api.post(REQUEST_OTP_URL, {'email': '  SRE.Lead@CrimsonPulse.IO  '}, format='json')
        assert res.status_code == 200
        assert 'verification code has been sent' in res.data['message']
        assert res.data['cooldownSeconds'] >= 10
        assert 5 <= res.data['expiresInMinutes'] <= 10

        assert len(mail.outbox) == 1
        sent = mail.outbox[0]
        assert sent.to == [active_user.email]
        raw_otp = _extract_otp_from_email(sent)

        # OTP must NEVER appear in HTTP response or logs
        assert raw_otp not in str(res.data)
        assert raw_otp not in caplog.text

        record = PasswordResetOTP.objects.get(user=active_user, is_used=False)
        assert record.otp_hash
        assert record.otp_hash != raw_otp
        assert raw_otp not in record.otp_hash
        expiry_delta = record.expires_at - record.created_at
        assert timedelta(minutes=5) <= expiry_delta <= timedelta(minutes=10)

    def test_unregistered_and_inactive_emails_rejected_without_sending_otp(self, api, active_user, db):
        # 1. Non-existent email returns 404 and sends zero emails / creates zero OTPs
        unknown_res = api.post(REQUEST_OTP_URL, {'email': 'nobody@example.com'}, format='json')
        assert unknown_res.status_code == 404
        assert unknown_res.data['error'] is True
        assert 'No account found with this email address' in unknown_res.data['message']
        assert len(mail.outbox) == 0
        assert PasswordResetOTP.objects.count() == 0

        # 2. Verify OTP for unregistered email also returns 404
        verify_unknown = api.post(VERIFY_OTP_URL, {'email': 'nobody@example.com', 'otp': '000000'}, format='json')
        assert verify_unknown.status_code == 404
        assert 'No account found with this email address' in verify_unknown.data['message']

        # 3. Inactive account is rejected cleanly without sending OTP
        inactive_user = User.objects.create_user(
            email='disabled@crimsonpulse.io',
            password='ValidPassword123!',
            name='Disabled User',
            is_active=False,
        )
        inactive_res = api.post(REQUEST_OTP_URL, {'email': inactive_user.email}, format='json')
        assert inactive_res.status_code == 400
        assert 'disabled' in inactive_res.data['message'].lower()
        assert len(mail.outbox) == 0

        # 4. Registered active email succeeds and dispatches OTP
        known_res = api.post(REQUEST_OTP_URL, {'email': active_user.email}, format='json')
        assert known_res.status_code == 200
        assert len(mail.outbox) == 1

    def test_otp_expiry_rejected(self, api, active_user):
        req_res = api.post(REQUEST_OTP_URL, {'email': active_user.email}, format='json')
        assert req_res.status_code == 200
        raw_otp = _extract_otp_from_email(mail.outbox[0])

        record = PasswordResetOTP.objects.get(user=active_user)
        record.expires_at = timezone.now() - timedelta(seconds=1)
        record.save(update_fields=['expires_at'])

        verify_res = api.post(
            VERIFY_OTP_URL,
            {'email': active_user.email, 'otp': raw_otp},
            format='json',
        )
        assert verify_res.status_code == 400
        assert 'Invalid or expired verification code' in verify_res.data['message']

    def test_otp_expiry_is_clamped_to_at_least_five_minutes(self, settings):
        settings.PASSWORD_RESET_OTP_EXPIRY_MINUTES = 2
        assert _get_otp_expiry_minutes() == 5

    def test_otp_expiry_is_clamped_to_at_most_ten_minutes(self, settings):
        settings.PASSWORD_RESET_OTP_EXPIRY_MINUTES = 30
        assert _get_otp_expiry_minutes() == 10

    def test_invalid_otp_and_max_attempts_lockout(self, api, active_user):
        api.post(REQUEST_OTP_URL, {'email': active_user.email}, format='json')
        raw_otp = _extract_otp_from_email(mail.outbox[0])
        wrong_otp = '999999' if raw_otp != '999999' else '888888'

        # First 4 failed attempts return 400
        for expected_attempts in range(1, 5):
            res = api.post(
                VERIFY_OTP_URL,
                {'email': active_user.email, 'otp': wrong_otp},
                format='json',
            )
            assert res.status_code == 400
            record = PasswordResetOTP.objects.get(user=active_user)
            assert record.attempts == expected_attempts
            assert record.is_used is False

        # 5th failed attempt triggers max-attempts lockout (429) and invalidates OTP
        fifth_res = api.post(
            VERIFY_OTP_URL,
            {'email': active_user.email, 'otp': wrong_otp},
            format='json',
        )
        assert fifth_res.status_code == 429
        assert 'Maximum verification attempts exceeded' in fifth_res.data['message']

        record = PasswordResetOTP.objects.get(user=active_user)
        assert record.attempts == 5
        assert record.is_used is True

        # 6th attempt even with the real OTP stays locked out
        locked_res = api.post(
            VERIFY_OTP_URL,
            {'email': active_user.email, 'otp': raw_otp},
            format='json',
        )
        assert locked_res.status_code == 429

    def test_resend_cooldown_superseding_and_hourly_limit(self, api, active_user, settings):
        settings.PASSWORD_RESET_OTP_COOLDOWN_SECONDS = 60
        settings.PASSWORD_RESET_OTP_MAX_REQUESTS_PER_HOUR = 3
        # 1st send succeeds
        r1 = api.post(REQUEST_OTP_URL, {'email': active_user.email}, format='json')
        assert r1.status_code == 200
        otp1 = _extract_otp_from_email(mail.outbox[0])

        # Immediate resend blocked by cooldown
        r1_cd = api.post(REQUEST_OTP_URL, {'email': active_user.email}, format='json')
        assert r1_cd.status_code == 429
        assert 'Please wait' in r1_cd.data['message']

        # Advance 1st record past cooldown (65s ago) and resend -> succeeds and supersedes otp1
        rec1 = PasswordResetOTP.objects.filter(user=active_user).latest('created_at')
        PasswordResetOTP.objects.filter(id=rec1.id).update(created_at=timezone.now() - timedelta(seconds=65))

        r2 = api.post(REQUEST_OTP_URL, {'email': active_user.email}, format='json')
        assert r2.status_code == 200
        otp2 = _extract_otp_from_email(mail.outbox[1])
        rec1.refresh_from_db()
        assert rec1.is_used is True

        # Old OTP can no longer verify
        old_verify = api.post(VERIFY_OTP_URL, {'email': active_user.email, 'otp': otp1}, format='json')
        assert old_verify.status_code == 400

        # Advance 2nd record past cooldown and do 3rd send
        rec2 = PasswordResetOTP.objects.filter(user=active_user, is_used=False).latest('created_at')
        PasswordResetOTP.objects.filter(id=rec2.id).update(created_at=timezone.now() - timedelta(seconds=65))
        r3 = api.post(REQUEST_OTP_URL, {'email': active_user.email}, format='json')
        assert r3.status_code == 200

        # Advance 3rd record past cooldown -> 4th attempt within the same hour hits hourly limit
        rec3 = PasswordResetOTP.objects.filter(user=active_user, is_used=False).latest('created_at')
        PasswordResetOTP.objects.filter(id=rec3.id).update(created_at=timezone.now() - timedelta(seconds=65))
        r4 = api.post(REQUEST_OTP_URL, {'email': active_user.email}, format='json')
        assert r4.status_code == 429
        assert 'Too many verification code requests' in r4.data['message']
        assert otp2 != ''  # sanity

    def test_successful_reset_single_use_otp_password_strength_and_token_invalidation(self, api, active_user):
        # 1. Existing login session issues refresh token
        login_before = api.post(
            LOGIN_URL,
            {'email': active_user.email, 'password': 'InitialStrongPass!2026'},
            format='json',
        )
        assert login_before.status_code == 200
        old_refresh = login_before.data['tokens']['refresh']

        # 2. Request & verify OTP
        api.post(REQUEST_OTP_URL, {'email': active_user.email}, format='json')
        raw_otp = _extract_otp_from_email(mail.outbox[0])

        verify_res = api.post(
            VERIFY_OTP_URL,
            {'email': active_user.email, 'otp': raw_otp},
            format='json',
        )
        assert verify_res.status_code == 200
        assert verify_res.data['verified'] is True
        reset_token = verify_res.data['reset_token']
        assert reset_token

        # 3. Same OTP cannot be verified a second time
        replay_otp_res = api.post(
            VERIFY_OTP_URL,
            {'email': active_user.email, 'otp': raw_otp},
            format='json',
        )
        assert replay_otp_res.status_code == 400

        # 4. Weak password and mismatched confirmation rejected cleanly
        mismatch_res = api.post(
            RESET_PASSWORD_URL,
            {
                'email': active_user.email,
                'reset_token': reset_token,
                'new_password': 'BrandNewStrong!Pass99',
                'confirm_password': 'DifferentStrong!Pass99',
            },
            format='json',
        )
        assert mismatch_res.status_code == 400

        weak_res = api.post(
            RESET_PASSWORD_URL,
            {
                'email': active_user.email,
                'reset_token': reset_token,
                'new_password': 'password123',
                'confirm_password': 'password123',
            },
            format='json',
        )
        assert weak_res.status_code == 400

        # 5. Valid strong password resets password successfully
        reset_res = api.post(
            RESET_PASSWORD_URL,
            {
                'email': active_user.email,
                'reset_token': reset_token,
                'new_password': 'BrandNewStrong!Pass99',
                'confirm_password': 'BrandNewStrong!Pass99',
            },
            format='json',
        )
        assert reset_res.status_code == 200
        assert 'Password reset successfully' in reset_res.data['message']

        # 6. Reset token cannot be replayed
        replay_reset = api.post(
            RESET_PASSWORD_URL,
            {
                'email': active_user.email,
                'reset_token': reset_token,
                'new_password': 'AnotherStrong!Pass100',
                'confirm_password': 'AnotherStrong!Pass100',
            },
            format='json',
        )
        assert replay_reset.status_code == 400

        # 7. Old password fails, new password authenticates, and prior refresh token is blacklisted
        old_login = api.post(
            LOGIN_URL,
            {'email': active_user.email, 'password': 'InitialStrongPass!2026'},
            format='json',
        )
        assert old_login.status_code == 401

        new_login = api.post(
            LOGIN_URL,
            {'email': active_user.email, 'password': 'BrandNewStrong!Pass99'},
            format='json',
        )
        assert new_login.status_code == 200

        stale_refresh_res = api.post(REFRESH_URL, {'refresh': old_refresh}, format='json')
        assert stale_refresh_res.status_code == 401

    def test_missing_smtp_credentials_returns_503_without_exposing_secrets(self, api, active_user, settings, caplog):
        settings.EMAIL_BACKEND = 'django.core.mail.backends.smtp.EmailBackend'
        settings.EMAIL_HOST_USER = ''
        settings.EMAIL_HOST_PASSWORD = ''

        res_known = api.post(REQUEST_OTP_URL, {'email': active_user.email}, format='json')
        res_unknown = api.post(REQUEST_OTP_URL, {'email': 'other@example.com'}, format='json')

        assert res_known.status_code == 503
        assert res_unknown.status_code == 404
        assert 'EMAIL_HOST_PASSWORD' not in str(res_known.data)
        assert 'EMAIL_HOST_USER' not in str(res_known.data)
        assert PasswordResetOTP.objects.filter(user=active_user).count() == 0

    def test_smtp_credentials_never_appear_in_responses_or_logs(self, api, active_user, settings, caplog):
        settings.EMAIL_BACKEND = 'django.core.mail.backends.locmem.EmailBackend'
        settings.EMAIL_HOST_USER = 'sender@gmail.com'
        settings.EMAIL_HOST_PASSWORD = 'super-secret-app-password'

        caplog.set_level(logging.DEBUG)
        res = api.post(REQUEST_OTP_URL, {'email': active_user.email}, format='json')
        assert res.status_code == 200
        assert 'super-secret-app-password' not in str(res.data)
        assert 'super-secret-app-password' not in caplog.text

    def test_settings_change_password_remains_authenticated_without_otp(self, api, active_user):
        api.force_authenticate(user=active_user)

        wrong_old = api.post(
            CHANGE_PASSWORD_URL,
            {'old_password': 'WrongCurrentPassword!', 'new_password': 'UpdatedSettings!Pass2026'},
            format='json',
        )
        assert wrong_old.status_code == 400

        ok_res = api.post(
            CHANGE_PASSWORD_URL,
            {'old_password': 'InitialStrongPass!2026', 'new_password': 'UpdatedSettings!Pass2026'},
            format='json',
        )
        assert ok_res.status_code == 200
        assert ok_res.data['status'] == 'success'
        assert len(mail.outbox) == 0
        assert PasswordResetOTP.objects.count() == 0

        api.force_authenticate(user=None)
        login_res = api.post(
            LOGIN_URL,
            {'email': active_user.email, 'password': 'UpdatedSettings!Pass2026'},
            format='json',
        )
        assert login_res.status_code == 200

    def test_database_error_returns_structured_503_instead_of_generic_500(self, api, active_user):
        with patch(
            'apps.accounts.services.PasswordResetOTP.objects.filter',
            side_effect=ProgrammingError('relation "cp_password_reset_otps" does not exist'),
        ):
            res = api.post(REQUEST_OTP_URL, {'email': active_user.email}, format='json')

        assert res.status_code == 503
        assert res.data['error'] is True
        assert 'database migrations' in res.data['message'].lower()

    def test_smtp_delivery_failure_cleans_up_otp_and_returns_503_not_500(self, api, active_user):
        with patch('apps.accounts.services.send_mail', side_effect=ConnectionRefusedError('Connection refused')):
            res = api.post(REQUEST_OTP_URL, {'email': active_user.email}, format='json')

        assert res.status_code == 503
        assert res.data['error'] is True
        assert 'Unable to send verification email' in res.data['message']
        assert PasswordResetOTP.objects.filter(user=active_user).count() == 0

    def test_smtp_ssl_port_465_accepted_without_tls_conflict(self, api, active_user, settings):
        settings.EMAIL_BACKEND = 'django.core.mail.backends.smtp.EmailBackend'
        settings.EMAIL_HOST = 'smtp.gmail.com'
        settings.EMAIL_PORT = 465
        settings.EMAIL_USE_SSL = True
        settings.EMAIL_USE_TLS = False
        settings.EMAIL_HOST_USER = 'crimsonpulseai.team@gmail.com'
        settings.EMAIL_HOST_PASSWORD = 'app-password-placeholder'

        with patch('apps.accounts.services.send_mail', return_value=1) as mock_send:
            res = api.post(REQUEST_OTP_URL, {'email': active_user.email}, format='json')

        assert res.status_code == 200
        assert mock_send.call_count == 1

    def test_transient_smtp_connection_refused_retries_with_gmail_port_fallback(self, api, active_user, settings):
        settings.EMAIL_BACKEND = 'django.core.mail.backends.smtp.EmailBackend'
        settings.EMAIL_HOST = 'smtp.gmail.com'
        settings.EMAIL_PORT = 465
        settings.EMAIL_USE_SSL = True
        settings.EMAIL_USE_TLS = False
        settings.EMAIL_HOST_USER = 'crimsonpulseai.team@gmail.com'
        settings.EMAIL_HOST_PASSWORD = 'app-password-placeholder'

        with (
            patch('apps.accounts.services.time.sleep') as mock_sleep,
            patch(
                'apps.accounts.services.send_mail',
                side_effect=[ConnectionRefusedError(61, 'Connection refused'), 1],
            ) as mock_send,
        ):
            res = api.post(REQUEST_OTP_URL, {'email': active_user.email}, format='json')

        assert res.status_code == 200
        assert mock_send.call_count == 2
        assert mock_sleep.call_count == 1
        fallback_conn = mock_send.call_args_list[1].kwargs['connection']
        assert fallback_conn.port == 587
        assert fallback_conn.use_tls is True
        assert fallback_conn.use_ssl is False

    def test_smtp_auth_error_does_not_retry_and_cleans_up_otp(self, api, active_user, settings):
        settings.EMAIL_BACKEND = 'django.core.mail.backends.smtp.EmailBackend'
        settings.EMAIL_HOST = 'smtp.gmail.com'
        settings.EMAIL_PORT = 465
        settings.EMAIL_USE_SSL = True
        settings.EMAIL_USE_TLS = False
        settings.EMAIL_HOST_USER = 'crimsonpulseai.team@gmail.com'
        settings.EMAIL_HOST_PASSWORD = 'wrong-password'

        with patch(
            'apps.accounts.services.send_mail',
            side_effect=smtplib.SMTPAuthenticationError(535, b'Username and Password not accepted'),
        ) as mock_send:
            res = api.post(REQUEST_OTP_URL, {'email': active_user.email}, format='json')

        assert res.status_code == 503
        assert mock_send.call_count == 1
        assert PasswordResetOTP.objects.filter(user=active_user).count() == 0


