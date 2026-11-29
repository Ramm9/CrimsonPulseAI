"""
Model Artifact Storage & Cryptographic Integrity Backend.

Provides a storage abstraction separating local filesystem persistence
(default for single-node development/deployment) from future object-store adapters
(S3/GCS), enforcing strict path sanitization, containment checks, atomic writes,
0o600 file permissions, non-overwrite protections, and mandatory SHA-256 verification.
"""
from abc import ABC, abstractmethod
import hashlib
import os
from pathlib import Path
import re
import tempfile
from typing import Any, Optional
import joblib
from django.conf import settings

_SAFE_TOKEN_RE = re.compile(r'[^a-zA-Z0-9._-]+')


def sanitize_artifact_token(raw_value: str, fallback: str = 'artifact') -> str:
    """Strips path traversal characters and unsafe punctuation from path components."""
    cleaned = _SAFE_TOKEN_RE.sub('_', (raw_value or '').strip())
    cleaned = cleaned.replace('..', '_').strip('._-')
    return cleaned or fallback


def compute_file_sha256(filepath: str) -> str:
    hasher = hashlib.sha256()
    with open(filepath, 'rb') as f:
        while chunk := f.read(65536):
            hasher.update(chunk)
    return hasher.hexdigest()


class ModelArtifactStorage(ABC):
    """Abstract interface for ML model artifact persistence."""

    @abstractmethod
    def build_artifact_path(self, project_slug: str, environment: str, model_version: str) -> str:
        raise NotImplementedError

    @abstractmethod
    def save_artifact(self, obj: Any, filepath: str, allow_overwrite: bool = False) -> str:
        raise NotImplementedError

    @abstractmethod
    def load_artifact(self, filepath: str, expected_checksum: Optional[str], require_checksum: bool = True) -> Any:
        raise NotImplementedError

    @abstractmethod
    def artifact_exists(self, filepath: str) -> bool:
        raise NotImplementedError


class LocalFilesystemArtifactStorage(ModelArtifactStorage):
    """
    Secure local filesystem artifact storage anchored strictly to ANOMALY_ML_MODEL_DIR.
    """

    def __init__(self, base_dir: Optional[str | Path] = None):
        configured = base_dir or getattr(
            settings,
            'ANOMALY_ML_MODEL_DIR',
            settings.BASE_DIR / 'storage' / 'ml_models',
        )
        self.base_dir = os.path.realpath(str(configured))

    def ensure_contained(self, filepath: str) -> str:
        """
        Resolves symlinks and ensures target path resides strictly inside base_dir.
        Prevents path-traversal writes or arbitrary local deserialization.
        """
        if not filepath:
            raise ValueError("Empty artifact path rejected.")
        raw_parts = Path(filepath).parts
        if '..' in raw_parts:
            raise ValueError(f"Path traversal sequence rejected in artifact path: {filepath}")

        resolved_target = os.path.realpath(filepath)
        base_with_sep = self.base_dir.rstrip(os.sep) + os.sep
        if resolved_target != self.base_dir and not resolved_target.startswith(base_with_sep):
            raise ValueError(
                f"Security violation: artifact path '{filepath}' resolves outside "
                f"authorized storage directory '{self.base_dir}'."
            )
        return resolved_target

    def build_artifact_path(self, project_slug: str, environment: str, model_version: str) -> str:
        safe_slug = sanitize_artifact_token(project_slug, 'project')
        safe_env = sanitize_artifact_token(environment, 'development')
        safe_ver = sanitize_artifact_token(model_version, 'v1')

        project_dir = os.path.join(self.base_dir, safe_slug, safe_env)
        filename = f"model_{safe_slug}_{safe_env}_{safe_ver}.joblib"
        candidate = os.path.join(project_dir, filename)
        return self.ensure_contained(candidate)

    def artifact_exists(self, filepath: str) -> bool:
        try:
            contained = self.ensure_contained(filepath)
            return os.path.isfile(contained)
        except ValueError:
            return False

    def save_artifact(self, obj: Any, filepath: str, allow_overwrite: bool = False) -> str:
        contained = self.ensure_contained(filepath)
        target_dir = os.path.dirname(contained)
        os.makedirs(target_dir, mode=0o750, exist_ok=True)

        if not allow_overwrite and os.path.exists(contained):
            raise FileExistsError(
                f"Refusing to overwrite existing model artifact at '{contained}'. "
                "Provide a distinct model version to preserve active/historical artifacts."
            )

        # Atomic write via temporary file in the same filesystem/directory
        fd, tmp_path = tempfile.mkstemp(prefix='.tmp_model_', suffix='.joblib', dir=target_dir)
        os.close(fd)
        try:
            joblib.dump(obj, tmp_path)
            try:
                os.chmod(tmp_path, 0o600)
            except OSError:
                pass
            checksum = compute_file_sha256(tmp_path)
            os.replace(tmp_path, contained)
            return checksum
        except Exception:
            if os.path.exists(tmp_path):
                try:
                    os.remove(tmp_path)
                except OSError:
                    pass
            raise

    def load_artifact(
        self,
        filepath: str,
        expected_checksum: Optional[str],
        require_checksum: bool = True,
    ) -> Any:
        contained = self.ensure_contained(filepath)
        if not os.path.isfile(contained):
            raise FileNotFoundError(f"Model artifact not found at {contained}")

        if require_checksum and not (expected_checksum and expected_checksum.strip()):
            raise ValueError(
                "Model artifact checksum is required before deserialization; "
                "unverified Joblib loading is forbidden."
            )

        actual_checksum = compute_file_sha256(contained)
        if expected_checksum and actual_checksum != expected_checksum:
            raise ValueError(
                f"Model artifact checksum mismatch! Expected {expected_checksum}, "
                f"found {actual_checksum}. Aborting model loading for security."
            )

        return joblib.load(contained)


def get_artifact_storage() -> ModelArtifactStorage:
    return LocalFilesystemArtifactStorage()
