"""
Isolation Forest Machine Learning Detector Wrapper for CrimsonPulse.

Encapsulates scikit-learn IsolationForest, provides calibrated/normalized outlier scoring,
strict feature schema verification, statistical baseline preservation, explainability attribution,
and cryptographically verified Joblib persistence via ModelArtifactStorage.
"""
import os
from pathlib import Path
from typing import Dict, Any, Tuple, Optional, List
import numpy as np
import pandas as pd
import sklearn
from sklearn.ensemble import IsolationForest
from apps.anomalies.ml.constants import (
    CORE_FEATURE_NAMES,
    FEATURE_SCHEMA_VERSION,
    DEFAULT_CONTAMINATION,
    DEFAULT_N_ESTIMATORS,
    DEFAULT_RANDOM_STATE,
    ANOMALY_SCORE_THRESHOLD,
    get_feature_names_for_schema,
)
from apps.anomalies.ml.storage import (
    compute_file_sha256,
    get_artifact_storage,
)


class CrimsonIsolationForest:
    """
    Production wrapper for scikit-learn's IsolationForest detector.
    """

    def __init__(
        self,
        n_estimators: int = DEFAULT_N_ESTIMATORS,
        contamination: float = DEFAULT_CONTAMINATION,
        random_state: int = DEFAULT_RANDOM_STATE,
        version: str = "v1.0.0",
        feature_schema_version: str = FEATURE_SCHEMA_VERSION,
        feature_names: Optional[List[str]] = None,
    ):
        self.n_estimators = n_estimators
        self.contamination = contamination
        self.random_state = random_state
        self.version = version
        self.feature_schema_version = feature_schema_version
        self.feature_names = (
            list(feature_names)
            if feature_names
            else get_feature_names_for_schema(feature_schema_version)
        )
        self.sklearn_version = sklearn.__version__
        self.model = IsolationForest(
            n_estimators=self.n_estimators,
            contamination=self.contamination,
            random_state=self.random_state,
            bootstrap=False,
            n_jobs=-1,
        )
        self.is_fitted = False
        self.training_baselines: Dict[str, Dict[str, float]] = {}
        self.training_sample_count: int = 0

    def _prepare_matrix(self, X: pd.DataFrame) -> pd.DataFrame:
        if X is None or X.empty:
            raise ValueError("Feature matrix is empty.")
        missing = [c for c in self.feature_names if c not in X.columns]
        if missing:
            raise ValueError(
                f"Feature schema mismatch (expected schema '{self.feature_schema_version}'): "
                f"missing required columns {missing}."
            )
        X_clean = X[self.feature_names].astype(float).replace([np.inf, -np.inf], np.nan).fillna(0.0)
        return X_clean

    def fit(self, X: pd.DataFrame) -> "CrimsonIsolationForest":
        """
        Fits IsolationForest on the ordered feature matrix and captures empirical
        baseline statistics strictly from the training split.
        """
        X_clean = self._prepare_matrix(X)
        if len(X_clean) < 2:
            raise ValueError("At least 2 feature windows are required to fit IsolationForest.")

        self.model.fit(X_clean)
        self.is_fitted = True
        self.training_sample_count = len(X_clean)

        self.training_baselines = {}
        for col in self.feature_names:
            series = X_clean[col].to_numpy(dtype=float)
            mean_val = float(np.mean(series))
            std_val = float(np.std(series)) if len(series) > 1 else 1.0
            p50_val = float(np.median(series))
            self.training_baselines[col] = {
                'mean': mean_val,
                'std': std_val if std_val > 0.0001 else 1.0,
                'median': p50_val,
                'min': float(np.min(series)),
                'max': float(np.max(series)),
            }

        return self

    def decision_function(self, X: pd.DataFrame) -> np.ndarray:
        if not self.is_fitted:
            raise RuntimeError("Model is not fitted.")
        X_clean = self._prepare_matrix(X)
        return self.model.decision_function(X_clean)

    def predict(self, X: pd.DataFrame) -> np.ndarray:
        """Returns -1 for outliers, 1 for inliers."""
        if not self.is_fitted:
            raise RuntimeError("Model is not fitted.")
        X_clean = self._prepare_matrix(X)
        return self.model.predict(X_clean)

    def calibrate_score(self, decision_values: np.ndarray) -> np.ndarray:
        """
        Transforms decision_function values monotonically into [0.0, 1.0] outlier distance:
          S_norm = 1.0 / (1.0 + exp(15.0 * decision_function))
        Note: S_norm is a scaled detector distance score, NOT a Bayesian probability.
        """
        k = 15.0
        clipped_dec = np.clip(decision_values, -5.0, 5.0)
        calibrated = 1.0 / (1.0 + np.exp(k * clipped_dec))
        return np.round(calibrated, 4)

    def score(self, X: pd.DataFrame) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
        """
        Evaluates feature matrix, returning `(is_anomaly_mask, raw_decision_scores, normalized_scores)`.

        Combines scikit-learn IsolationForest path isolation with an upward operational
        Out-Of-Distribution (OOD) safeguard so extreme surges far above training maxima
        or sudden 5xx surges above a zero-error baseline cannot hide behind tree-depth
        saturation on small/low-variance training samples.
        """
        X_clean = self._prepare_matrix(X)
        raw_dec = self.model.decision_function(X_clean)
        preds = self.model.predict(X_clean)
        norm_scores = self.calibrate_score(raw_dec).copy()

        ood_kpis = (
            'avg_latency_ms',
            'p95_latency_ms',
            'p99_latency_ms',
            'max_latency_ms',
            'latency_ratio_to_baseline',
            'server_error_rate',
            'overall_error_rate',
            'status_5xx_count',
        )
        baselines = self.training_baselines or {}
        for i in range(len(X_clean)):
            row = X_clean.iloc[i]
            peak_ood_z = 0.0
            for col in ood_kpis:
                if col not in baselines:
                    continue
                val = float(row[col])
                base = baselines[col]
                base_mean = float(base.get('mean', 0.0))
                base_std = max(float(base.get('std', 1.0)), 1.0)
                base_max = float(base.get('max', base_mean))

                # Only engage OOD safeguard when observation clears the historical training ceiling significantly
                if val > base_max and val > (base_mean + 4.0 * base_std):
                    if 'error_rate' in col and val < 5.0:
                        continue
                    z_up = (val - base_mean) / base_std
                    peak_ood_z = max(peak_ood_z, z_up)

            if peak_ood_z >= 5.0:
                ood_score = float(1.0 / (1.0 + np.exp(-0.5 * (peak_ood_z - 5.0))))
                norm_scores[i] = max(float(norm_scores[i]), round(ood_score, 4))

        is_anomaly = (preds == -1) | (norm_scores >= ANOMALY_SCORE_THRESHOLD)
        return is_anomaly, raw_dec, norm_scores

    def explain_sample(self, row: pd.Series) -> Dict[str, Any]:
        """
        Computes statistical z-score deviations against fitted training baselines
        to highlight contributing metric dimensions (statistical deviation, not TreeSHAP causality).
        """
        deviations = []
        for col in self.feature_names:
            val = float(row.get(col, 0.0))
            baseline = self.training_baselines.get(col, {'mean': 0.0, 'std': 1.0, 'median': 0.0})
            mean = baseline['mean']
            std = baseline['std']
            z_score = (val - mean) / std if std > 0 else 0.0

            if abs(z_score) >= 1.5 or (
                col in ('overall_error_rate', 'server_error_rate', 'p95_latency_ms') and val > mean
            ):
                diff = val - mean
                pct_change = (diff / mean * 100.0) if mean > 0 else 100.0
                deviations.append({
                    'feature': col,
                    'observed': round(val, 2),
                    'baseline': round(mean, 2),
                    'z_score': round(z_score, 2),
                    'pct_change': round(pct_change, 1),
                    'direction': 'elevated' if val > mean else 'depressed',
                })

        deviations.sort(key=lambda d: abs(d['z_score']), reverse=True)
        return {
            'top_contributing_features': deviations[:5],
            'total_deviating_features': len(deviations),
            'attribution_method': 'baseline_z_score',
        }

    def save(
        self,
        filepath: str,
        allow_overwrite: bool = False,
        enforce_storage_root: bool = False,
    ) -> str:
        """
        Serializes model artifact atomically with 0o600 permissions and returns SHA-256 checksum.
        """
        if '..' in Path(filepath).parts:
            raise ValueError(f"Path traversal sequence rejected in artifact path: {filepath}")

        storage = get_artifact_storage()
        if enforce_storage_root:
            return storage.save_artifact(self, filepath, allow_overwrite=allow_overwrite)

        # Standalone save path (e.g. unit test temp directory): enforce atomic write + permissions
        from apps.anomalies.ml.storage import LocalFilesystemArtifactStorage
        temp_storage = LocalFilesystemArtifactStorage(base_dir=os.path.dirname(os.path.abspath(filepath)))
        return temp_storage.save_artifact(self, filepath, allow_overwrite=allow_overwrite)

    @classmethod
    def load(
        cls,
        filepath: str,
        expected_checksum: Optional[str] = None,
        enforce_storage_root: bool = False,
        require_checksum: bool = False,
    ) -> "CrimsonIsolationForest":
        """
        Verifies path safety and SHA-256 checksum before deserializing Joblib artifact.
        """
        if '..' in Path(filepath).parts:
            raise ValueError(f"Path traversal sequence rejected in artifact path: {filepath}")

        if enforce_storage_root:
            storage = get_artifact_storage()
            obj = storage.load_artifact(
                filepath,
                expected_checksum=expected_checksum,
                require_checksum=True,
            )
        else:
            if not os.path.isfile(filepath):
                raise FileNotFoundError(f"Model artifact not found at {filepath}")
            if require_checksum and not (expected_checksum and expected_checksum.strip()):
                raise ValueError("Artifact checksum is required.")
            actual_checksum = compute_file_sha256(filepath)
            if expected_checksum and actual_checksum != expected_checksum:
                raise ValueError(
                    f"Model artifact checksum mismatch! Expected {expected_checksum}, "
                    f"found {actual_checksum}. Aborting model loading for security."
                )
            import joblib
            obj = joblib.load(filepath)

        if not isinstance(obj, CrimsonIsolationForest):
            raise TypeError("Deserialized object is not an instance of CrimsonIsolationForest.")
        if not getattr(obj, 'feature_names', None):
            obj.feature_names = list(CORE_FEATURE_NAMES)
        if not getattr(obj, 'feature_schema_version', None):
            obj.feature_schema_version = (
                'v1.0' if len(obj.feature_names) == 20 and 'median_latency_ms' in obj.feature_names else FEATURE_SCHEMA_VERSION
            )
        return obj
