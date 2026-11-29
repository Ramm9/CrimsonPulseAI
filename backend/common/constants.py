# Role Constants
ROLE_OWNER = 'owner'
ROLE_ADMIN = 'admin'
ROLE_DEVELOPER = 'developer'
ROLE_VIEWER = 'viewer'

ROLE_CHOICES = (
    (ROLE_OWNER, 'Owner'),
    (ROLE_ADMIN, 'Admin'),
    (ROLE_DEVELOPER, 'Developer'),
    (ROLE_VIEWER, 'Viewer'),
)

# Health Status Constants
HEALTH_HEALTHY = 'healthy'
HEALTH_DEGRADED = 'degraded'
HEALTH_CRITICAL = 'critical'
HEALTH_UNKNOWN = 'unknown'
HEALTH_INSUFFICIENT_DATA = 'unknown'

HEALTH_CHOICES = (
    (HEALTH_HEALTHY, 'Healthy'),
    (HEALTH_DEGRADED, 'Degraded'),
    (HEALTH_CRITICAL, 'Critical'),
    (HEALTH_UNKNOWN, 'Insufficient Data'),
)

# Incident Severity Constants
SEVERITY_CRITICAL = 'critical'
SEVERITY_HIGH = 'high'
SEVERITY_MEDIUM = 'medium'
SEVERITY_LOW = 'low'

SEVERITY_CHOICES = (
    (SEVERITY_CRITICAL, 'Critical'),
    (SEVERITY_HIGH, 'High'),
    (SEVERITY_MEDIUM, 'Medium'),
    (SEVERITY_LOW, 'Low'),
)

# Incident Status Constants
INCIDENT_STATUS_OPEN = 'open'
INCIDENT_STATUS_ACKNOWLEDGED = 'acknowledged'
INCIDENT_STATUS_INVESTIGATING = 'investigating'
INCIDENT_STATUS_RESOLVED = 'resolved'

INCIDENT_STATUS_CHOICES = (
    (INCIDENT_STATUS_OPEN, 'Open'),
    (INCIDENT_STATUS_ACKNOWLEDGED, 'Acknowledged'),
    (INCIDENT_STATUS_INVESTIGATING, 'Investigating'),
    (INCIDENT_STATUS_RESOLVED, 'Resolved'),
)

# Anomaly Status Constants
ANOMALY_STATUS_ACTIVE = 'active'
ANOMALY_STATUS_ACKNOWLEDGED = 'acknowledged'
ANOMALY_STATUS_RESOLVED = 'resolved'
ANOMALY_STATUS_FALSE_POSITIVE = 'false_positive'

ANOMALY_STATUS_CHOICES = (
    (ANOMALY_STATUS_ACTIVE, 'Active'),
    (ANOMALY_STATUS_ACKNOWLEDGED, 'Acknowledged'),
    (ANOMALY_STATUS_RESOLVED, 'Resolved'),
    (ANOMALY_STATUS_FALSE_POSITIVE, 'False Positive'),
)

# Environment Choices
ENV_DEVELOPMENT = 'development'
ENV_STAGING = 'staging'
ENV_PRODUCTION = 'production'

ENVIRONMENT_CHOICES = (
    (ENV_DEVELOPMENT, 'Development'),
    (ENV_STAGING, 'Staging'),
    (ENV_PRODUCTION, 'Production'),
)

# HTTP Methods
HTTP_METHODS = ('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS')
HTTP_METHOD_CHOICES = tuple((m, m) for m in HTTP_METHODS)

# ML Model Lifecycle Statuses
MODEL_STATUS_NOT_TRAINED = 'NOT_TRAINED'
MODEL_STATUS_COLLECTING_DATA = 'COLLECTING_DATA'
MODEL_STATUS_INSUFFICIENT_DATA = 'INSUFFICIENT_DATA'
MODEL_STATUS_TRAINING = 'TRAINING'
MODEL_STATUS_TRAINED = 'TRAINED'
MODEL_STATUS_EVALUATION_FAILED = 'EVALUATION_FAILED'
MODEL_STATUS_READY_FOR_ACTIVATION = 'READY_FOR_ACTIVATION'
MODEL_STATUS_ACTIVE = 'ACTIVE'
MODEL_STATUS_RETIRED = 'RETIRED'

MODEL_STATUS_CHOICES = (
    (MODEL_STATUS_NOT_TRAINED, 'Not Trained'),
    (MODEL_STATUS_COLLECTING_DATA, 'Collecting Data'),
    (MODEL_STATUS_INSUFFICIENT_DATA, 'Insufficient Training Data'),
    (MODEL_STATUS_TRAINING, 'Training'),
    (MODEL_STATUS_TRAINED, 'Trained'),
    (MODEL_STATUS_EVALUATION_FAILED, 'Evaluation Failed'),
    (MODEL_STATUS_READY_FOR_ACTIVATION, 'Ready for Activation'),
    (MODEL_STATUS_ACTIVE, 'Active'),
    (MODEL_STATUS_RETIRED, 'Retired'),
)

# Anomaly Feedback Types
FEEDBACK_CONFIRMED_ANOMALY = 'confirmed_anomaly'
FEEDBACK_FALSE_POSITIVE = 'false_positive'
FEEDBACK_EXPECTED_BEHAVIOR = 'expected_behavior'
FEEDBACK_NEEDS_INVESTIGATION = 'needs_investigation'

FEEDBACK_TYPE_CHOICES = (
    (FEEDBACK_CONFIRMED_ANOMALY, 'Confirmed Anomaly'),
    (FEEDBACK_FALSE_POSITIVE, 'False Positive'),
    (FEEDBACK_EXPECTED_BEHAVIOR, 'Expected Behavior'),
    (FEEDBACK_NEEDS_INVESTIGATION, 'Needs Investigation'),
)

# Detector Sources
DETECTOR_SOURCE_RULE = 'cp-rule-detector-v1.0'
DETECTOR_SOURCE_ML = 'cp-isolation-forest-v1.0'
DETECTOR_SOURCE_HYBRID = 'cp-hybrid-detector-v1.0'
