import json
from django.core.management.base import BaseCommand
from apps.anomalies.ml.data_readiness import (
    assess_project_data_readiness,
    assess_global_data_readiness,
)


class Command(BaseCommand):
    help = "Audits stored telemetry in Neon PostgreSQL to assess per-project or global readiness for Isolation Forest training."

    def add_arguments(self, parser):
        parser.add_argument('--project', type=str, default=None, help='Project ID or slug (omit or pass --global for workspace summary)')
        parser.add_argument('--env', type=str, default=None, help='Environment (development, staging, production)')
        parser.add_argument('--window', type=int, default=5, help='Aggregation window in minutes (default: 5)')
        parser.add_argument('--global', dest='global_audit', action='store_true', help='Show explicit global summary alongside isolated per-project breakdowns')
        parser.add_argument('--json', action='store_true', help='Output raw JSON report')

    def handle(self, *args, **options):
        project_id = options.get('project')
        env = options.get('env')
        window = options.get('window', 5)
        global_audit = bool(options.get('global_audit')) or (not project_id and not env)

        if global_audit and (not project_id or project_id == 'all'):
            bundle = assess_global_data_readiness(window_minutes=window)
            if options.get('json'):
                self.stdout.write(json.dumps(bundle, indent=2, default=str))
                return

            g = bundle['global_summary']
            self.stdout.write("=" * 80)
            self.stdout.write("CRIMSONPULSE AI — GLOBAL & PER-PROJECT TELEMETRY READINESS AUDIT")
            self.stdout.write("=" * 80)
            self.stdout.write(self.style.WARNING(f"NOTE: {bundle['warning']}"))
            self.stdout.write("-" * 80)
            self.stdout.write(f"Global Combined Events:      {g['total_events']} ({g['app_events']} app, {g['preflight_events']} OPTIONS excluded)")
            self.stdout.write(f"Global Combined Windows:     {g['usable_windows_count']} (min {g['required_windows_count']}, rec {g['recommended_windows_count']})")
            self.stdout.write(f"Ready Project/Env Scopes:    {bundle['ready_scopes_count']} / {bundle['total_project_env_scopes']}")
            self.stdout.write("-" * 80)
            self.stdout.write("PER-PROJECT / ENVIRONMENT ISOLATED READINESS:")
            for pr in bundle['project_readiness']:
                flag = "READY" if pr['ready_for_training'] else pr['status']
                self.stdout.write(
                    f"  • {pr['project_slug']} [{pr['environment']}]: {flag} | "
                    f"windows={pr['usable_windows_count']}/{pr['required_windows_count']} | "
                    f"app_events={pr['app_events']} | hours={pr['distinct_hours_count']}"
                )
            self.stdout.write("=" * 80)
            return

        report = assess_project_data_readiness(
            project_id=project_id,
            environment=env,
            window_minutes=window,
        )

        if options.get('json'):
            self.stdout.write(json.dumps(report, indent=2, default=str))
            return

        self.stdout.write("=" * 72)
        self.stdout.write("CRIMSONPULSE AI — PROJECT TELEMETRY DATA READINESS AUDIT")
        self.stdout.write("=" * 72)
        self.stdout.write(f"Audit Scope:             {report.get('scope', 'project').upper()}")
        self.stdout.write(f"Target Project:          {project_id or 'All Projects'}")
        self.stdout.write(f"Target Environment:      {env or 'All Environments'}")
        self.stdout.write(f"Aggregation Window:      {window} minutes")
        self.stdout.write("-" * 72)
        self.stdout.write(f"Readiness Verdict:       {report['status']}")
        self.stdout.write(f"Ready for Training:      {'YES' if report['ready_for_training'] else 'NO'}")
        self.stdout.write(f"Verdict Explanation:     {report['reason']}")
        self.stdout.write("-" * 72)
        self.stdout.write(f"Total Telemetry Events:  {report['total_events']}")
        self.stdout.write(f"Application Events:      {report['app_events']}")
        self.stdout.write(f"OPTIONS Preflights:      {report['preflight_events']} (strictly excluded from ML training)")
        self.stdout.write(
            f"Usable Time Windows:     {report['usable_windows_count']} "
            f"(min: {report['required_windows_count']}, recommended: {report.get('recommended_windows_count', 50)})"
        )
        self.stdout.write(f"Monitored Endpoints:     {report['endpoints_count']}")
        self.stdout.write(f"Historical Duration:     {report['time_coverage_hours']} hours across {report['distinct_hours_count']} distinct hours")
        self.stdout.write(f"Earliest Event:          {report.get('earliest_event')}")
        self.stdout.write(f"Latest Event:            {report.get('latest_event')}")
        self.stdout.write("-" * 72)
        self.stdout.write("Status Code Breakdown:")
        for code_grp, cnt in report.get('status_code_distribution', {}).items():
            self.stdout.write(f"  {code_grp}: {cnt}")
        self.stdout.write("-" * 72)
        self.stdout.write("Recommendations:")
        for rec in report.get('recommendations', []):
            self.stdout.write(f"  • {rec}")
        self.stdout.write("=" * 72)
