import hashlib
from django.db import models
from django.utils import timezone
from pgvector.django import VectorField
from apps.incidents.models import Incident
from apps.projects.models import Project
from common.utils import generate_id

def default_investigation_id() -> str:
    return generate_id('inv')

def default_message_id() -> str:
    return generate_id('msg')

def default_card_id() -> str:
    return generate_id('evd')

def default_checklist_id() -> str:
    return generate_id('chk')

def default_rag_document_id() -> str:
    return generate_id('ragdoc')

def default_rag_chunk_id() -> str:
    return generate_id('ragchk')

def compute_rag_source_key(project_id: str | None, repo_name: str, source_path: str) -> str:
    raw = f"{project_id or 'global'}::{repo_name or 'workspace'}::{source_path}"
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()

class Investigation(models.Model):
    id = models.CharField(
        max_length=64,
        primary_key=True,
        default=default_investigation_id,
        editable=False,
    )
    incident = models.OneToOneField(
        Incident,
        on_delete=models.CASCADE,
        related_name='investigation',
    )
    suggested_actions = models.JSONField(default=list, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = 'cp_investigations'
        verbose_name = 'Investigation'
        verbose_name_plural = 'Investigations'
        ordering = ['-created_at']

    def __str__(self):
        return f"Investigation for Incident: {self.incident.title}"

class InvestigationMessage(models.Model):
    ROLE_CHOICES = (
        ('user', 'User'),
        ('assistant', 'Assistant'),
        ('system', 'System'),
    )

    id = models.CharField(
        max_length=64,
        primary_key=True,
        default=default_message_id,
        editable=False,
    )
    investigation = models.ForeignKey(
        Investigation,
        on_delete=models.CASCADE,
        related_name='messages',
    )
    role = models.CharField(max_length=16, choices=ROLE_CHOICES, default='assistant')
    content = models.TextField()
    evidence_refs = models.JSONField(default=list, blank=True)
    model_used = models.CharField(max_length=128, blank=True, default='')
    token_usage = models.JSONField(default=dict, blank=True)
    retrieval_metadata = models.JSONField(default=dict, blank=True)
    timestamp = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = 'cp_investigation_messages'
        verbose_name = 'Investigation Message'
        verbose_name_plural = 'Investigation Messages'
        ordering = ['timestamp']

    def __str__(self):
        return f"[{self.role}] {self.content[:40]}..."

class EvidenceCard(models.Model):
    TYPE_CHOICES = (
        ('metric', 'Metric'),
        ('log', 'Log'),
        ('deployment', 'Deployment'),
        ('pattern', 'Pattern'),
        ('correlation', 'Correlation'),
    )

    SEVERITY_CHOICES = (
        ('info', 'Info'),
        ('warning', 'Warning'),
        ('critical', 'Critical'),
    )

    id = models.CharField(
        max_length=64,
        primary_key=True,
        default=default_card_id,
        editable=False,
    )
    investigation = models.ForeignKey(
        Investigation,
        on_delete=models.CASCADE,
        related_name='evidence_cards',
    )
    title = models.CharField(max_length=255)
    card_type = models.CharField(max_length=32, choices=TYPE_CHOICES, default='metric')
    content = models.TextField()
    source = models.CharField(max_length=255, blank=True, default='')
    verified = models.BooleanField(default=False)
    data = models.JSONField(default=dict, blank=True)
    severity = models.CharField(max_length=16, choices=SEVERITY_CHOICES, default='info')

    class Meta:
        db_table = 'cp_evidence_cards'
        verbose_name = 'Evidence Card'
        verbose_name_plural = 'Evidence Cards'
        ordering = ['id']

    def __str__(self):
        return f"{self.title} ({self.card_type})"

class DebugChecklistItem(models.Model):
    PRIORITY_CHOICES = (
        ('high', 'High'),
        ('medium', 'Medium'),
        ('low', 'Low'),
    )

    id = models.CharField(
        max_length=64,
        primary_key=True,
        default=default_checklist_id,
        editable=False,
    )
    investigation = models.ForeignKey(
        Investigation,
        on_delete=models.CASCADE,
        related_name='debug_checklist',
    )
    label = models.CharField(max_length=512)
    completed = models.BooleanField(default=False)
    priority = models.CharField(max_length=16, choices=PRIORITY_CHOICES, default='medium')

    class Meta:
        db_table = 'cp_debug_checklist_items'
        verbose_name = 'Debug Checklist Item'
        verbose_name_plural = 'Debug Checklist Items'
        ordering = ['id']

    def __str__(self):
        return f"[{'X' if self.completed else ' '}] {self.label}"


class KnowledgeDocument(models.Model):
    DOC_TYPE_CHOICES = (
        ('source_view', 'Django View'),
        ('source_url', 'Django URL Routing'),
        ('source_serializer', 'Django Serializer'),
        ('source_model', 'Django Model'),
        ('source_service', 'Backend Service / Task'),
        ('source_code', 'Source Code'),
        ('api_client', 'API Client Implementation'),
        ('architecture_doc', 'Architecture Documentation'),
        ('troubleshooting_doc', 'Troubleshooting Documentation'),
        ('runbook', 'Runbook'),
        ('incident_note', 'Verified Incident Note'),
    )

    id = models.CharField(
        max_length=64,
        primary_key=True,
        default=default_rag_document_id,
        editable=False,
    )
    source_key = models.CharField(max_length=64, unique=True)
    project = models.ForeignKey(
        Project,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name='rag_documents',
    )
    repo_name = models.CharField(max_length=128, blank=True, default='', db_index=True)
    source_path = models.CharField(max_length=1024, db_index=True)
    doc_type = models.CharField(max_length=32, choices=DOC_TYPE_CHOICES, default='source_code', db_index=True)
    title = models.CharField(max_length=255)
    content_hash = models.CharField(max_length=64, db_index=True)
    doc_version = models.PositiveIntegerField(default=1)
    is_active = models.BooleanField(default=True, db_index=True)
    metadata = models.JSONField(default=dict, blank=True)
    last_indexed_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = 'cp_rag_documents'
        verbose_name = 'RAG Knowledge Document'
        verbose_name_plural = 'RAG Knowledge Documents'
        ordering = ['-updated_at']
        indexes = [
            models.Index(fields=['project', 'doc_type', 'is_active']),
            models.Index(fields=['repo_name', 'is_active']),
        ]

    def __str__(self):
        scope = self.project.slug if self.project_id else 'workspace'
        return f"[{scope}] {self.source_path} (v{self.doc_version})"


class DocumentChunk(models.Model):
    id = models.CharField(
        max_length=64,
        primary_key=True,
        default=default_rag_chunk_id,
        editable=False,
    )
    document = models.ForeignKey(
        KnowledgeDocument,
        on_delete=models.CASCADE,
        related_name='chunks',
    )
    project = models.ForeignKey(
        Project,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name='rag_chunks',
    )
    chunk_index = models.PositiveIntegerField()
    chunk_text = models.TextField()
    content_hash = models.CharField(max_length=64, db_index=True)
    doc_version = models.PositiveIntegerField(default=1)
    source_path = models.CharField(max_length=1024, db_index=True)
    doc_type = models.CharField(max_length=32, db_index=True)
    metadata = models.JSONField(default=dict, blank=True)
    embedding = VectorField(null=True, blank=True)
    embedding_model = models.CharField(max_length=128, blank=True, default='', db_index=True)
    embedding_dimensions = models.PositiveIntegerField(null=True, blank=True, db_index=True)
    embedded_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = 'cp_rag_document_chunks'
        verbose_name = 'RAG Document Chunk'
        verbose_name_plural = 'RAG Document Chunks'
        ordering = ['document', 'chunk_index']
        constraints = [
            models.UniqueConstraint(
                fields=['document', 'chunk_index'],
                name='unique_rag_doc_chunk_index',
            ),
        ]
        indexes = [
            models.Index(fields=['project', 'embedding_model', 'embedding_dimensions']),
            models.Index(fields=['doc_type', 'doc_version']),
        ]

    def __str__(self):
        return f"{self.source_path}#chunk{self.chunk_index} (v{self.doc_version})"

