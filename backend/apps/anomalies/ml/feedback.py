"""
Human Review and False-Positive Feedback Tracking for Anomaly Intelligence.

Enforces tenant & role permissions, prevents duplicate identical reviews while
retaining full audit history, and computes exact non-double-counted empirical
review distributions (without fabricating ground-truth accuracy metrics).
"""
from typing import Dict, Any, Optional
from django.db import transaction
from django.db.models import Q
from apps.anomalies.models import Anomaly, AnomalyFeedback
from apps.projects.models import Project
from common.constants import (
    ROLE_VIEWER,
    FEEDBACK_CONFIRMED_ANOMALY,
    FEEDBACK_FALSE_POSITIVE,
    FEEDBACK_EXPECTED_BEHAVIOR,
    FEEDBACK_NEEDS_INVESTIGATION,
    ANOMALY_STATUS_FALSE_POSITIVE,
    ANOMALY_STATUS_RESOLVED,
    ANOMALY_STATUS_ACKNOWLEDGED,
)


def record_anomaly_feedback(
    anomaly_id: str,
    user: Any,
    feedback_type: str,
    reason: str = '',
    severity_adjustment: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Records an authorized operator review on an anomaly and updates its status.
    Rejects unauthenticated, cross-tenant, and read-only (`viewer`) submissions.
    """
    anomaly = (
        Anomaly.objects.select_related('project', 'project__organization')
        .filter(Q(id=anomaly_id) | Q(id=anomaly_id.replace('-', '_')) | Q(id=anomaly_id.replace('_', '-')))
        .first()
    )
    if not anomaly:
        return {'success': False, 'status_code': 404, 'message': f"Anomaly '{anomaly_id}' not found."}

    if not user or not getattr(user, 'is_authenticated', False):
        return {'success': False, 'status_code': 401, 'message': 'Authentication required.'}

    if not getattr(user, 'is_staff', False):
        membership = anomaly.project.organization.memberships.filter(user=user).first()
        if not membership:
            return {
                'success': False,
                'status_code': 403,
                'message': 'You lack permission to review anomalies for this project.',
            }
        if membership.role == ROLE_VIEWER:
            return {
                'success': False,
                'status_code': 403,
                'message': 'Viewers have read-only access and cannot submit anomaly feedback.',
            }

    clean_reason = (reason or '').strip()

    with transaction.atomic():
        latest_by_user = (
            AnomalyFeedback.objects.select_for_update()
            .filter(anomaly=anomaly, user=user)
            .order_by('-created_at')
            .first()
        )
        if (
            latest_by_user
            and latest_by_user.feedback_type == feedback_type
            and (latest_by_user.reason or '').strip() == clean_reason
            and latest_by_user.severity_adjustment == severity_adjustment
        ):
            return {
                'success': False,
                'status_code': 409,
                'message': 'Duplicate identical review already recorded for this user and anomaly.',
            }

        feedback_entry = AnomalyFeedback.objects.create(
            anomaly=anomaly,
            user=user,
            feedback_type=feedback_type,
            reason=clean_reason,
            severity_adjustment=severity_adjustment,
        )

        if feedback_type == FEEDBACK_FALSE_POSITIVE:
            anomaly.status = ANOMALY_STATUS_FALSE_POSITIVE
        elif feedback_type == FEEDBACK_CONFIRMED_ANOMALY:
            anomaly.status = ANOMALY_STATUS_ACKNOWLEDGED
        elif feedback_type == FEEDBACK_EXPECTED_BEHAVIOR:
            anomaly.status = ANOMALY_STATUS_RESOLVED

        update_fields = ['status', 'updated_at']
        if severity_adjustment:
            anomaly.severity = severity_adjustment
            update_fields.append('severity')

        anomaly.save(update_fields=update_fields)

    return {
        'success': True,
        'status_code': 201,
        'feedback_id': feedback_entry.id,
        'anomaly_id': anomaly.id,
        'new_status': anomaly.status,
        'feedback_type': feedback_type,
    }


def calculate_false_positive_metrics(
    project_id: Optional[str] = None,
    environment: Optional[str] = None,
    time_range: Optional[str] = None,
    start_time: Any = None,
    end_time: Any = None,
    queryset: Any = None,
) -> Dict[str, Any]:
    """
    Computes empirical anomaly review distributions using distinct anomaly records
    based on each anomaly's latest human review decision (preventing M2M double counting).
    Unreviewed anomalies remain in `unreviewed_count` and are never counted as false positives.
    """
    if queryset is not None:
        qs = queryset
    else:
        qs = Anomaly.objects.all()
        if project_id and project_id != 'all':
            project_obj = Project.objects.filter(Q(id=project_id) | Q(slug=project_id)).first()
            if project_obj:
                qs = qs.filter(project=project_obj)
            else:
                qs = qs.none()

        if environment and environment != 'all':
            env_norm = environment.strip().lower()
            qs = qs.filter(Q(environment=env_norm) | (Q(environment='') & Q(project__environment=env_norm)))

        if start_time is not None and end_time is not None:
            qs = qs.filter(detected_at__gte=start_time, detected_at__lte=end_time)
        elif time_range and str(time_range).strip().lower() != 'all':
            from apps.metrics.services import calculate_time_windows
            w_start, w_end, _, _ = calculate_time_windows(time_range)
            qs = qs.filter(detected_at__gte=w_start, detected_at__lte=w_end)

    total_anomalies = qs.count()
    reviewed_anomalies = list(
        qs.filter(feedback_entries__isnull=False)
        .distinct()
        .prefetch_related('feedback_entries')
    )
    reviewed_count = len(reviewed_anomalies)
    unreviewed_count = max(0, total_anomalies - reviewed_count)

    if reviewed_count == 0:
        return {
            'has_feedback': False,
            'message': 'No feedback recorded',
            'false_positive_rate': None,
            'total_anomalies': total_anomalies,
            'reviewed_count': 0,
            'unreviewed_count': unreviewed_count,
            'confirmed_count': 0,
            'false_positive_count': 0,
            'expected_behavior_count': 0,
            'needs_investigation_count': 0,
        }

    confirmed_count = 0
    fp_count = 0
    expected_count = 0
    investigate_count = 0

    for anom in reviewed_anomalies:
        # Use latest review event per anomaly so multiple audit entries never double count one anomaly
        entries = list(anom.feedback_entries.all())
        entries.sort(key=lambda e: e.created_at, reverse=True)
        latest_type = entries[0].feedback_type if entries else None

        if anom.status == ANOMALY_STATUS_FALSE_POSITIVE or latest_type == FEEDBACK_FALSE_POSITIVE:
            fp_count += 1
        elif latest_type == FEEDBACK_CONFIRMED_ANOMALY:
            confirmed_count += 1
        elif latest_type == FEEDBACK_EXPECTED_BEHAVIOR:
            expected_count += 1
        elif latest_type == FEEDBACK_NEEDS_INVESTIGATION:
            investigate_count += 1

    fp_rate = round((fp_count / float(reviewed_count)) * 100.0, 2)

    return {
        'has_feedback': True,
        'message': f"{fp_count} false positives out of {reviewed_count} reviewed anomalies ({fp_rate}%).",
        'false_positive_rate': fp_rate,
        'total_anomalies': total_anomalies,
        'reviewed_count': reviewed_count,
        'unreviewed_count': unreviewed_count,
        'confirmed_count': confirmed_count,
        'false_positive_count': fp_count,
        'expected_behavior_count': expected_count,
        'needs_investigation_count': investigate_count,
    }
