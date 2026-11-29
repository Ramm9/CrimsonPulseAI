from django.urls import path
from apps.anomalies.views import (
    AnomalyListView,
    AnomalyDetailView,
    AnomalyStatsView,
    AnomalyFeedbackView,
    MLDataReadinessView,
    MLModelListView,
    MLModelTrainView,
    MLModelEvaluateView,
    MLModelActivateView,
    MLModelRollbackView,
    MLInferenceRunListView,
    MLInferenceRunTriggerView,
    MLDriftView,
    AnomalyFeedbackMetricsView,
)

app_name = 'anomalies'

urlpatterns = [
    path('', AnomalyListView.as_view(), name='anomaly-list'),
    path('stats/', AnomalyStatsView.as_view(), name='anomaly-stats'),
    path('feedback/metrics/', AnomalyFeedbackMetricsView.as_view(), name='feedback-metrics'),
    path('ml/readiness/', MLDataReadinessView.as_view(), name='ml-readiness'),
    path('ml/models/', MLModelListView.as_view(), name='ml-models'),
    path('ml/train/', MLModelTrainView.as_view(), name='ml-train'),
    path('ml/infer/', MLInferenceRunTriggerView.as_view(), name='ml-infer'),
    path('ml/inference-runs/', MLInferenceRunListView.as_view(), name='ml-inference-runs'),
    path('ml/models/<str:model_id>/evaluate/', MLModelEvaluateView.as_view(), name='ml-evaluate'),
    path('ml/models/<str:model_id>/activate/', MLModelActivateView.as_view(), name='ml-activate'),
    path('ml/models/<str:model_id>/rollback/', MLModelRollbackView.as_view(), name='ml-rollback'),
    path('ml/drift/', MLDriftView.as_view(), name='ml-drift'),
    path('<str:anomaly_id>/feedback/', AnomalyFeedbackView.as_view(), name='anomaly-feedback'),
    path('<str:anomaly_id>/', AnomalyDetailView.as_view(), name='anomaly-detail'),
]
