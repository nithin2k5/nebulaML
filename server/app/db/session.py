"""
Database configuration and initialization for Seefold
Creates MySQL database and tables if they don't exist
"""

import re
import threading
from contextlib import contextmanager
from time import monotonic, sleep
from typing import Optional

import mysql.connector
from mysql.connector import Error
from mysql.connector.errors import PoolError
from mysql.connector.pooling import MySQLConnectionPool

from app.core.config import settings
from app.core.logging import logger

# ── Connection pool ──────────────────────────────────────────────────────────
# Every request used to open a fresh MySQL connection — a TCP handshake plus
# auth round-trip per call, across ~79 call sites. The pool hands out reusable
# connections instead; `connection.close()` returns one to the pool rather than
# tearing it down, so existing callers keep working unchanged.
_pool: Optional[MySQLConnectionPool] = None
_pool_lock = threading.Lock()


def _get_pool() -> MySQLConnectionPool:
    """Build the pool on first use (double-checked, so it survives threads)."""
    global _pool
    if _pool is None:
        with _pool_lock:
            if _pool is None:
                _pool = MySQLConnectionPool(
                    pool_name="seefold",
                    pool_size=settings.db_pool_size,
                    # Reset session state between checkouts so one caller's
                    # temp tables / session vars can't leak into the next.
                    pool_reset_session=True,
                    host=settings.db_host,
                    port=settings.db_port,
                    user=settings.db_user,
                    password=settings.db_password,
                    database=settings.db_name,
                )
                logger.info(f"✓ MySQL connection pool ready (size={settings.db_pool_size})")
    return _pool


def reset_pool() -> None:
    """Drop the pool so the next call rebuilds it. Used by tests and after a
    config change; connections already checked out are unaffected."""
    global _pool
    with _pool_lock:
        _pool = None


def create_database():
    """Create database if it doesn't exist"""
    try:
        # Connect without database
        connection = mysql.connector.connect(
            host=settings.db_host,
            port=settings.db_port,
            user=settings.db_user,
            password=settings.db_password
        )

        cursor = connection.cursor()

        # Create database. The name is an identifier, so it cannot be bound as a
        # parameter — validate it instead of interpolating whatever is in config.
        if not re.fullmatch(r"[A-Za-z0-9_]+", settings.db_name):
            raise ValueError(
                f"Invalid DB_NAME {settings.db_name!r}: expected letters, digits and underscores only"
            )
        cursor.execute(f"CREATE DATABASE IF NOT EXISTS `{settings.db_name}`")
        logger.info(f"✓ Database '{settings.db_name}' ready")

        cursor.close()
        connection.close()
        return True

    except Error as e:
        logger.error(f"✗ Error creating database: {e}")
        return False


def _checkout(pool):
    """Absorb short bursts without growing the pool or waiting indefinitely."""
    deadline = monotonic() + 1.0
    while True:
        try:
            return pool.get_connection()
        except PoolError as exc:
            # Connector/Python has no blocking checkout. Only retry exhaustion,
            # never configuration errors or a query that might have run.
            remaining = deadline - monotonic()
            if remaining <= 0 or "pool exhausted" not in str(exc).lower():
                raise
            sleep(min(0.005, remaining))


def get_db_connection():
    """Check a connection out of the pool, or None if that fails.

    The caller owns it and must `close()` it — which returns it to the pool
    rather than disconnecting. Prefer the `db_cursor()` context manager below,
    which does that for you even when the body raises.
    """
    try:
        connection = _checkout(_get_pool())
    except Error as e:
        if "pool exhausted" in str(e).lower():
            logger.error(
                f"✗ Connection pool exhausted (size={settings.db_pool_size}). "
                "Timed out waiting for a connection. Check concurrency and missing close() calls."
            )
        else:
            logger.error(f"✗ Error connecting to database: {e}")
        return None

    try:
        # A pooled connection can have been dropped server-side by wait_timeout
        # while it sat idle. Ping-with-reconnect revives it; far cheaper than
        # the full connect this function used to do every time.
        connection.ping(reconnect=True, attempts=2, delay=0)
    except Error as e:
        logger.error(f"✗ Pooled connection is dead and could not reconnect: {e}")
        try:
            connection.close()
        except Error:
            pass
        return None

    return connection


@contextmanager
def db_cursor(dictionary: bool = False, commit: bool = False):
    """Yield a cursor and always return the connection to the pool.

    Handlers that opened a connection by hand only closed it on the success
    path and inside `except Error`, so any other exception — a JSONDecodeError
    on a malformed row, say — escaped with the connection still checked out.
    Enough of those and the pool is exhausted and the app stops serving.

    Raises RuntimeError if the database is unreachable, so callers fail loudly
    instead of silently treating it as an empty result.
    """
    connection = get_db_connection()
    if connection is None:
        raise RuntimeError("Database connection unavailable")

    cursor = None
    try:
        cursor = connection.cursor(dictionary=dictionary)
        yield cursor
        if commit:
            connection.commit()
    except Exception:
        if commit:
            try:
                connection.rollback()
            except Error:
                pass
        raise
    finally:
        if cursor is not None:
            try:
                cursor.close()
            except Error:
                pass
        try:
            connection.close()
        except Error:
            pass


def migrate_users_otp_columns(connection) -> None:
    """
    Older deployments may have `users` without OTP columns; CREATE TABLE IF NOT EXISTS
    does not add new columns. Login/verify UPDATE those columns and would fail with 500.
    """
    try:
        cur = connection.cursor()
        cur.execute("SHOW COLUMNS FROM users LIKE 'verification_code'")
        if not cur.fetchone():
            cur.execute("ALTER TABLE users ADD COLUMN verification_code VARCHAR(32) NULL")
            logger.info("Migrated: added users.verification_code")
        cur.execute("SHOW COLUMNS FROM users LIKE 'verification_code_expires'")
        if not cur.fetchone():
            cur.execute(
                "ALTER TABLE users ADD COLUMN verification_code_expires TIMESTAMP NULL"
            )
            logger.info("Migrated: added users.verification_code_expires")
        cur.execute("SHOW COLUMNS FROM users LIKE 'pending_email'")
        if not cur.fetchone():
            cur.execute(
                "ALTER TABLE users ADD COLUMN pending_email VARCHAR(255) NULL"
            )
            logger.info("Migrated: added users.pending_email")
        cur.execute("SHOW COLUMNS FROM users LIKE 'verification_attempts'")
        if not cur.fetchone():
            cur.execute(
                "ALTER TABLE users ADD COLUMN verification_attempts INT NOT NULL DEFAULT 0"
            )
            logger.info("Migrated: added users.verification_attempts")
        cur.execute("SHOW COLUMNS FROM users LIKE 'verification_purpose'")
        if not cur.fetchone():
            cur.execute(
                "ALTER TABLE users ADD COLUMN verification_purpose VARCHAR(16) NOT NULL DEFAULT 'sign_in'"
            )
            logger.info("Migrated: added users.verification_purpose")
        cur.execute("SHOW COLUMNS FROM pending_registrations LIKE 'verification_attempts'")
        if not cur.fetchone():
            cur.execute(
                "ALTER TABLE pending_registrations "
                "ADD COLUMN verification_attempts INT NOT NULL DEFAULT 0"
            )
            logger.info("Migrated: added pending_registrations.verification_attempts")
        connection.commit()
        cur.close()
    except Error as e:
        logger.error(f"migrate_users_otp_columns: {e}")
        raise


USER_COLUMNS = (
    ("plan", "VARCHAR(16) NOT NULL DEFAULT 'free'"),
    ("email_alerts", "BOOLEAN NOT NULL DEFAULT TRUE"),
)


def migrate_users_columns(connection) -> None:
    """Give accounts created before plans and email alerts their defaults."""
    with connection.cursor() as cursor:
        for column, ddl in USER_COLUMNS:
            cursor.execute(f"SHOW COLUMNS FROM users LIKE '{column}'")
            if not cursor.fetchone():
                cursor.execute(f"ALTER TABLE users ADD COLUMN {column} {ddl}")
                logger.info(f"Migrated: added users.{column}")
    connection.commit()


def migrate_auto_retrain_configs(connection) -> None:
    """Repair `auto_retrain_configs` on databases built before the duplicate
    CREATE TABLE was removed.

    create_tables() used to declare this table twice with different columns.
    Both were IF NOT EXISTS, so the first one won and the schema every caller
    actually reads — min_new_annotations, annotations_since_last_train,
    last_triggered_at — was never created. The table only ever held config
    rows that the broken code could not read anyway, so adding the missing
    columns is enough; nothing needs migrating across.
    """
    wanted = {
        "min_new_annotations": "INT DEFAULT 50",
        "annotations_since_last_train": "INT DEFAULT 0",
        "last_triggered_at": "TIMESTAMP NULL",
    }
    try:
        cur = connection.cursor()
        cur.execute("SHOW TABLES LIKE 'auto_retrain_configs'")
        if not cur.fetchone():
            cur.close()
            return
        for column, ddl in wanted.items():
            cur.execute(f"SHOW COLUMNS FROM auto_retrain_configs LIKE '{column}'")
            if not cur.fetchone():
                cur.execute(
                    f"ALTER TABLE auto_retrain_configs ADD COLUMN {column} {ddl}"
                )
                logger.info(f"Migrated: added auto_retrain_configs.{column}")
        # threshold_value was NOT NULL with no default, so an upsert that does
        # not name it fails outright on a legacy table.
        cur.execute("SHOW COLUMNS FROM auto_retrain_configs LIKE 'threshold_value'")
        if cur.fetchone():
            cur.execute(
                "ALTER TABLE auto_retrain_configs MODIFY COLUMN threshold_value INT NULL DEFAULT NULL"
            )
            logger.info("Migrated: relaxed auto_retrain_configs.threshold_value")
        connection.commit()
        cur.close()
    except Error as e:
        logger.error(f"migrate_auto_retrain_configs: {e}")
        raise


def migrate_dataset_versions_task(connection) -> None:
    """Add `dataset_versions.task` where the table predates segmentation support.

    Every version that already exists was generated by the box-only path, so
    'detect' is the correct backfill rather than a placeholder — and the column
    is what stops a segmentation model being pointed at one of them.
    """
    try:
        cur = connection.cursor()
        cur.execute("SHOW TABLES LIKE 'dataset_versions'")
        if not cur.fetchone():
            cur.close()
            return
        cur.execute("SHOW COLUMNS FROM dataset_versions LIKE 'task'")
        if not cur.fetchone():
            cur.execute(
                "ALTER TABLE dataset_versions "
                "ADD COLUMN task VARCHAR(32) NOT NULL DEFAULT 'detect'"
            )
            logger.info("Migrated: added dataset_versions.task")
        connection.commit()
        cur.close()
    except Error as e:
        logger.error(f"migrate_dataset_versions_task: {e}")
        raise


def migrate_datasets_license_policy(connection) -> None:
    """Add `datasets.license_policy`; existing projects keep allowing any model."""
    try:
        cur = connection.cursor()
        cur.execute("SHOW TABLES LIKE 'datasets'")
        if not cur.fetchone():
            cur.close()
            return
        cur.execute("SHOW COLUMNS FROM datasets LIKE 'license_policy'")
        if not cur.fetchone():
            cur.execute(
                "ALTER TABLE datasets "
                "ADD COLUMN license_policy VARCHAR(16) NOT NULL DEFAULT 'any'"
            )
            logger.info("Migrated: added datasets.license_policy")
        connection.commit()
        cur.close()
    except Error as e:
        logger.error(f"migrate_datasets_license_policy: {e}")
        raise


def migrate_evaluations(connection) -> None:
    """Add columns `evaluations` gained after it first shipped.

    CREATE TABLE IF NOT EXISTS does not add columns to a table that already
    exists, so a deployment that ran the first version of the evaluation
    workbench has the table without these. Every reader treats them as
    optional, but the writer names them in an UPDATE, which would fail
    outright with "Unknown column".
    """
    wanted = {
        "confusion_matrix": "JSON",
        "version_id": "VARCHAR(255) NULL",
    }
    try:
        cur = connection.cursor()
        cur.execute("SHOW TABLES LIKE 'evaluations'")
        if not cur.fetchone():
            cur.close()
            return
        for column, ddl in wanted.items():
            cur.execute(f"SHOW COLUMNS FROM evaluations LIKE '{column}'")
            if not cur.fetchone():
                cur.execute(f"ALTER TABLE evaluations ADD COLUMN {column} {ddl}")
                logger.info(f"Migrated: added evaluations.{column}")
        connection.commit()
        cur.close()
    except Error as e:
        logger.error(f"migrate_evaluations: {e}")
        raise


def migrate_deployments(connection) -> None:
    """Add the settings of the upgrade check to a `deployments` table without them."""
    wanted = {"check_confidence": "FLOAT NOT NULL DEFAULT 0.25", "ignored_classes": "JSON NULL"}
    try:
        cur = connection.cursor()
        for column, ddl in wanted.items():
            cur.execute(f"SHOW COLUMNS FROM deployments LIKE '{column}'")
            if not cur.fetchone():
                cur.execute(f"ALTER TABLE deployments ADD COLUMN {column} {ddl}")
                logger.info(f"Migrated: added deployments.{column}")
        connection.commit()
        cur.close()
    except Error as e:
        logger.error(f"migrate_deployments: {e}")
        raise


def migrate_training_jobs(connection) -> None:
    """Let `training_jobs.status` hold 'cancelled'.

    The API has cancelled jobs since the cancel endpoint shipped, but the ENUM
    was never widened: under strict SQL mode the upsert for a cancelled job is
    rejected outright, and under a permissive mode MySQL stores '' instead —
    which then reloads after a restart as a job with no status at all.
    """
    try:
        cur = connection.cursor()
        cur.execute("SHOW COLUMNS FROM training_jobs LIKE 'status'")
        row = cur.fetchone()
        if row and "'cancelled'" not in str(row[1]):
            cur.execute(
                "ALTER TABLE training_jobs MODIFY COLUMN status "
                "ENUM('pending', 'running', 'completed', 'failed', 'cancelled') "
                "DEFAULT 'pending'"
            )
            logger.info("Migrated: training_jobs.status accepts 'cancelled'")
        connection.commit()
        cur.close()
    except Error as e:
        logger.error(f"migrate_training_jobs: {e}")
        raise


PROJECT_INDEXES = (
    ("dataset_images", "idx_project_upload", "dataset_id, uploaded_at, id"),
    ("annotations", "idx_project_review", "dataset_id, status, image_id"),
)


def migrate_project_indexes(connection):
    """Support the newest preview and reviewed count on existing installations."""
    with connection.cursor() as cursor:
        for table, name, columns in PROJECT_INDEXES:
            cursor.execute(
                "SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE() "
                "AND table_name = %s AND index_name = %s LIMIT 1", (table, name)
            )
            if not cursor.fetchone():
                try:
                    cursor.execute(f"CREATE INDEX {name} ON {table} ({columns})")
                except Error as exc:
                    if exc.errno != 1061:  # another instance may have created it
                        raise


def create_tables():
    """Create all required tables"""
    connection = get_db_connection()
    if not connection:
        return False

    try:
        cursor = connection.cursor()

        # Users table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS users (
                id INT AUTO_INCREMENT PRIMARY KEY,
                username VARCHAR(255) UNIQUE NOT NULL,
                email VARCHAR(255) UNIQUE NOT NULL,
                password_hash VARCHAR(255) NOT NULL,
                role ENUM('admin', 'user', 'viewer') DEFAULT 'user',
                plan VARCHAR(16) NOT NULL DEFAULT 'free',
                email_alerts BOOLEAN NOT NULL DEFAULT TRUE,
                is_verified BOOLEAN DEFAULT FALSE,
                verification_code VARCHAR(6),
                verification_code_expires TIMESTAMP NULL,
                verification_attempts INT NOT NULL DEFAULT 0,
                verification_purpose VARCHAR(16) NOT NULL DEFAULT 'sign_in',
                reset_token VARCHAR(255),
                reset_token_expires TIMESTAMP NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                INDEX idx_username (username),
                INDEX idx_email (email),
                INDEX idx_role (role)
            )
        """)
        logger.info("✓ Table 'users' ready")

        # Pending registrations table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS pending_registrations (
                id INT AUTO_INCREMENT PRIMARY KEY,
                username VARCHAR(255) NOT NULL,
                email VARCHAR(255) UNIQUE NOT NULL,
                role ENUM('admin', 'user', 'viewer') DEFAULT 'user',
                verification_code VARCHAR(6),
                verification_code_expires TIMESTAMP NULL,
                verification_attempts INT NOT NULL DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                INDEX idx_email (email)
            )
        """)
        logger.info("✓ Table 'pending_registrations' ready")
        migrate_users_otp_columns(connection)
        migrate_users_columns(connection)

        # Training runs started per account and month (UTC). Separate from
        # training_jobs, whose rows go away when a job is deleted.
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS plan_usage (
                user_id INT NOT NULL,
                period CHAR(7) NOT NULL,
                training_runs INT NOT NULL DEFAULT 0,
                PRIMARY KEY (user_id, period),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
        """)

        # "Nearly used" emails already sent, so each goes out once a month.
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS plan_alerts (
                user_id INT NOT NULL,
                resource VARCHAR(32) NOT NULL,
                period CHAR(7) NOT NULL,
                plan VARCHAR(16) NOT NULL,
                PRIMARY KEY (user_id, resource, period, plan),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
        """)

        # API Keys table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS refresh_tokens (
                jti CHAR(36) PRIMARY KEY,
                user_id INT NOT NULL,
                expires_at TIMESTAMP NOT NULL,
                revoked_at TIMESTAMP NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                INDEX idx_refresh_user (user_id),
                INDEX idx_refresh_expires (expires_at)
            )
        """)
        logger.info("✓ Table 'refresh_tokens' ready")

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS api_keys (
                id VARCHAR(36) PRIMARY KEY,
                user_id INT NOT NULL,
                name VARCHAR(255) NOT NULL,
                key_hash VARCHAR(255) NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                last_used_at TIMESTAMP NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
        """)

        # Datasets table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS datasets (
                id VARCHAR(255) PRIMARY KEY,
                user_id INT,
                name VARCHAR(255) NOT NULL,
                description TEXT,
                type VARCHAR(50) DEFAULT 'detection',
                classes JSON NOT NULL,
                total_images INT DEFAULT 0,
                annotated_images INT DEFAULT 0,
                license_policy VARCHAR(16) NOT NULL DEFAULT 'any',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                INDEX idx_user_id (user_id),
                INDEX idx_created_at (created_at)
            )
        """)
        logger.info("✓ Table 'datasets' ready")

        # Dataset images table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS dataset_images (
                id VARCHAR(255) PRIMARY KEY,
                dataset_id VARCHAR(255) NOT NULL,
                filename VARCHAR(255) NOT NULL,
                original_name VARCHAR(255),
                path VARCHAR(500) NOT NULL,
                annotated BOOLEAN DEFAULT FALSE,
                split ENUM('train', 'val', 'test') NULL,
                uploaded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (dataset_id) REFERENCES datasets(id) ON DELETE CASCADE,
                INDEX idx_dataset_id (dataset_id),
                INDEX idx_annotated (annotated),
                INDEX idx_split (split)
            )
        """)
        logger.info("✓ Table 'dataset_images' ready")

        # Annotations table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS annotations (
                id VARCHAR(255) PRIMARY KEY,
                dataset_id VARCHAR(255) NOT NULL,
                image_id VARCHAR(255) NOT NULL,
                image_name VARCHAR(255) NOT NULL,
                width INT NOT NULL,
                height INT NOT NULL,
                annotation_type VARCHAR(50) DEFAULT 'detection',
                boxes JSON NOT NULL,
                split ENUM('train', 'val', 'test') NULL,
                status ENUM('unlabeled', 'predicted', 'annotated', 'reviewed') DEFAULT 'annotated',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                FOREIGN KEY (dataset_id) REFERENCES datasets(id) ON DELETE CASCADE,
                FOREIGN KEY (image_id) REFERENCES dataset_images(id) ON DELETE CASCADE,
                INDEX idx_dataset_id (dataset_id),
                INDEX idx_image_id (image_id),
                INDEX idx_status (status)
            )
        """)
        logger.info("✓ Table 'annotations' ready")

        migrate_project_indexes(connection)

        # Dataset Versions table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS dataset_versions (
                id VARCHAR(255) PRIMARY KEY,
                dataset_id VARCHAR(255) NOT NULL,
                version_number INT NOT NULL,
                name VARCHAR(255),
                preprocessing JSON,
                augmentations JSON,
                total_images INT DEFAULT 0,
                task VARCHAR(32) NOT NULL DEFAULT 'detect',
                yaml_path VARCHAR(500),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (dataset_id) REFERENCES datasets(id) ON DELETE CASCADE,
                INDEX idx_dataset_id (dataset_id)
            )
        """)
        logger.info("✓ Table 'dataset_versions' ready")
        migrate_dataset_versions_task(connection)
        migrate_datasets_license_policy(connection)

        # Dataset Version Images table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS dataset_version_images (
                id VARCHAR(255) PRIMARY KEY,
                version_id VARCHAR(255) NOT NULL,
                original_image_id VARCHAR(255),
                filename VARCHAR(255) NOT NULL,
                path VARCHAR(500) NOT NULL,
                split ENUM('train', 'val', 'test') DEFAULT 'train',
                width INT NOT NULL,
                height INT NOT NULL,
                boxes JSON,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (version_id) REFERENCES dataset_versions(id) ON DELETE CASCADE,
                FOREIGN KEY (original_image_id) REFERENCES dataset_images(id) ON DELETE SET NULL,
                INDEX idx_version_id (version_id),
                INDEX idx_split (split)
            )
        """)
        logger.info("✓ Table 'dataset_version_images' ready")

        # Training jobs table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS training_jobs (
                id VARCHAR(255) PRIMARY KEY,
                user_id INT,
                dataset_id VARCHAR(255),
                model_name VARCHAR(255) NOT NULL,
                status ENUM('pending', 'running', 'completed', 'failed', 'cancelled') DEFAULT 'pending',
                progress INT DEFAULT 0,
                epochs INT NOT NULL,
                batch_size INT NOT NULL,
                config JSON,
                results JSON,
                error_message TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                FOREIGN KEY (dataset_id) REFERENCES datasets(id) ON DELETE SET NULL,
                INDEX idx_user_id (user_id),
                INDEX idx_status (status),
                INDEX idx_created_at (created_at)
            )
        """)
        migrate_training_jobs(connection)
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS training_queue (
                job_id VARCHAR(255) PRIMARY KEY,
                queued_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
                task JSON NOT NULL,
                slot TINYINT UNIQUE,
                heartbeat DATETIME(6),
                cancel_requested BOOLEAN NOT NULL DEFAULT FALSE,
                INDEX idx_fifo (queued_at, job_id),
                FOREIGN KEY (job_id) REFERENCES training_jobs(id) ON DELETE CASCADE
            )
        """)
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS training_dispatch (
                id TINYINT PRIMARY KEY
            )
        """)
        cursor.execute("INSERT IGNORE INTO training_dispatch (id) VALUES (1)")
        logger.info("✓ Table 'training_jobs' ready")

        # Inference history table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS inference_history (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT,
                model_name VARCHAR(255) NOT NULL,
                image_name VARCHAR(255),
                num_detections INT DEFAULT 0,
                confidence_threshold FLOAT,
                results JSON,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                INDEX idx_user_id (user_id),
                INDEX idx_created_at (created_at)
            )
        """)
        logger.info("✓ Table 'inference_history' ready")

        # Models table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS models (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT,
                name VARCHAR(255) NOT NULL,
                path VARCHAR(500) NOT NULL,
                type ENUM('pretrained', 'custom') DEFAULT 'custom',
                dataset_id VARCHAR(255),
                training_job_id VARCHAR(255),
                metrics JSON,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                INDEX idx_user_id (user_id),
                INDEX idx_type (type)
            )
        """)
        logger.info("✓ Table 'models' ready")

        # System logs table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS system_logs (
                id INT AUTO_INCREMENT PRIMARY KEY,
                level ENUM('INFO', 'WARNING', 'ERROR', 'CRITICAL') DEFAULT 'INFO',
                message TEXT NOT NULL,
                details JSON,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                INDEX idx_level (level),
                INDEX idx_created_at (created_at)
            )
        """)
        logger.info("✓ Table 'system_logs' ready")
        # Project members table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS project_members (
                id INT AUTO_INCREMENT PRIMARY KEY,
                dataset_id VARCHAR(255) NOT NULL,
                user_id INT NOT NULL,
                role ENUM('admin', 'annotator', 'viewer') DEFAULT 'annotator',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (dataset_id) REFERENCES datasets(id) ON DELETE CASCADE,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                UNIQUE KEY unique_membership (dataset_id, user_id)
            )
        """)
        logger.info("✓ Table 'project_members' ready")

        # Open invitations. A link works only while its row exists, so using,
        # cancelling or replacing an invitation is deleting the row.
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS project_invitations (
                id CHAR(36) PRIMARY KEY,
                dataset_id VARCHAR(255) NOT NULL,
                email VARCHAR(255) NOT NULL,
                role ENUM('admin', 'annotator', 'viewer') NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                expires_at DATETIME NOT NULL,
                FOREIGN KEY (dataset_id) REFERENCES datasets(id) ON DELETE CASCADE,
                UNIQUE KEY unique_invitation (dataset_id, email)
            )
        """)
        logger.info("✓ Table 'project_invitations' ready")

        # Activity logs table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS activity_logs (
                id INT AUTO_INCREMENT PRIMARY KEY,
                dataset_id VARCHAR(255) NOT NULL,
                user_id INT,
                action VARCHAR(255) NOT NULL,
                details JSON,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (dataset_id) REFERENCES datasets(id) ON DELETE CASCADE,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
                INDEX idx_dataset_id (dataset_id),
                INDEX idx_created_at (created_at)
            )
        """)
        logger.info("✓ Table 'activity_logs' ready")

        # Dataset quality snapshots table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS dataset_quality_snapshots (
                id INT AUTO_INCREMENT PRIMARY KEY,
                dataset_id VARCHAR(255) NOT NULL,
                overall_quality_score FLOAT NOT NULL,
                class_balance_score FLOAT NOT NULL,
                label_accuracy_score FLOAT NOT NULL,
                iou_consistency_score FLOAT NOT NULL,
                total_images INT NOT NULL,
                annotated_images INT NOT NULL,
                duplicate_count INT DEFAULT 0,
                near_duplicate_count INT DEFAULT 0,
                corrupt_count INT DEFAULT 0,
                blurry_count INT DEFAULT 0,
                full_snapshot JSON NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (dataset_id) REFERENCES datasets(id) ON DELETE CASCADE,
                INDEX idx_quality_dataset_id (dataset_id),
                INDEX idx_quality_created_at (created_at)
            )
        """)
        logger.info("✓ Table 'dataset_quality_snapshots' ready")

        # Monitoring inference logs table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS monitoring_logs (
                id INT AUTO_INCREMENT PRIMARY KEY,
                dataset_id VARCHAR(255) NOT NULL,
                model_job_id VARCHAR(255),
                model_name VARCHAR(255),
                image_name VARCHAR(255) NOT NULL,
                num_detections INT DEFAULT 0,
                confidence_scores JSON,
                avg_confidence FLOAT DEFAULT 0,
                class_counts JSON,
                inference_time_ms FLOAT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (dataset_id) REFERENCES datasets(id) ON DELETE CASCADE,
                INDEX idx_monitoring_dataset_id (dataset_id),
                INDEX idx_monitoring_created_at (created_at)
            )
        """)
        logger.info("✓ Table 'monitoring_logs' ready")

        # Active learning uncertain images table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS uncertain_images (
                id INT AUTO_INCREMENT PRIMARY KEY,
                dataset_id VARCHAR(255) NOT NULL,
                image_id VARCHAR(255) NOT NULL,
                filename VARCHAR(255) NOT NULL,
                low_confidence_detections JSON,
                high_confidence_detections JSON,
                total_detections INT DEFAULT 0,
                min_confidence FLOAT DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (dataset_id) REFERENCES datasets(id) ON DELETE CASCADE,
                UNIQUE KEY unique_uncertain (dataset_id, image_id),
                INDEX idx_uncertain_dataset_id (dataset_id)
            )
        """)
        logger.info("✓ Table 'uncertain_images' ready")

        # The model behind each project's permanent prediction address.
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS deployments (
                dataset_id VARCHAR(255) PRIMARY KEY,
                job_id VARCHAR(255) NULL,
                previous_job_id VARCHAR(255) NULL,
                deployed_at DATETIME NULL,
                capture BOOLEAN NOT NULL DEFAULT FALSE,
                capture_below FLOAT NOT NULL DEFAULT 0.5,
                FOREIGN KEY (dataset_id) REFERENCES datasets(id) ON DELETE CASCADE,
                FOREIGN KEY (job_id) REFERENCES training_jobs(id) ON DELETE SET NULL,
                FOREIGN KEY (previous_job_id) REFERENCES training_jobs(id) ON DELETE SET NULL
            )
        """)
        # Images the live model was unsure about. `scene` is a perceptual hash.
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS captured_images (
                id CHAR(36) PRIMARY KEY,
                dataset_id VARCHAR(255) NOT NULL,
                job_id VARCHAR(255) NOT NULL,
                filename VARCHAR(255) NOT NULL,
                original_name VARCHAR(255) NOT NULL,
                width INT NOT NULL,
                height INT NOT NULL,
                detections JSON NOT NULL,
                scene BIGINT UNSIGNED NOT NULL,
                waiting BOOLEAN NOT NULL DEFAULT TRUE,
                created_at DATETIME NOT NULL,
                FOREIGN KEY (dataset_id) REFERENCES datasets(id) ON DELETE CASCADE,
                INDEX idx_captured_waiting (dataset_id, waiting),
                INDEX idx_captured_created_at (created_at)
            )
        """)
        logger.info("✓ Tables 'deployments' and 'captured_images' ready")

        # A new model compared with the live one, one row per pair of models.
        migrate_deployments(connection)
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS upgrade_checks (
                id CHAR(36) PRIMARY KEY,
                dataset_id VARCHAR(255) NOT NULL,
                job_id VARCHAR(255) NOT NULL,
                live_job_id VARCHAR(255) NOT NULL,
                status ENUM('queued', 'running', 'done', 'failed') NOT NULL DEFAULT 'queued',
                progress INT NOT NULL DEFAULT 0,
                total INT NOT NULL DEFAULT 0,
                attempts INT NOT NULL DEFAULT 0,
                beat INT NOT NULL DEFAULT 0,
                heartbeat DATETIME NULL,
                notify BOOLEAN NOT NULL DEFAULT FALSE,
                result JSON NULL,
                error VARCHAR(500) NULL,
                created_at DATETIME NOT NULL,
                finished_at DATETIME NULL,
                UNIQUE KEY unique_upgrade_pair (job_id, live_job_id),
                FOREIGN KEY (dataset_id) REFERENCES datasets(id) ON DELETE CASCADE,
                FOREIGN KEY (job_id) REFERENCES training_jobs(id) ON DELETE CASCADE,
                FOREIGN KEY (live_job_id) REFERENCES training_jobs(id) ON DELETE CASCADE,
                INDEX idx_upgrade_status (status, created_at)
            )
        """)
        logger.info("✓ Table 'upgrade_checks' ready")

        # Auto-retrain configuration table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS auto_retrain_configs (
                dataset_id VARCHAR(255) PRIMARY KEY,
                enabled BOOLEAN DEFAULT FALSE,
                min_new_annotations INT DEFAULT 50,
                annotations_since_last_train INT DEFAULT 0,
                last_triggered_at TIMESTAMP NULL,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                FOREIGN KEY (dataset_id) REFERENCES datasets(id) ON DELETE CASCADE
            )
        """)
        logger.info("✓ Table 'auto_retrain_configs' ready")
        migrate_auto_retrain_configs(connection)

        # Image embeddings table
        #
        # One CLIP vector per image, stored as a raw float32 BLOB rather than
        # JSON: 512 floats are 2KB packed and roughly 10KB as JSON text, and
        # the whole dataset gets read on every search. `model` and `dim` are
        # recorded so vectors from a previous model are detectable instead of
        # being silently mixed into the same similarity space.
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS image_embeddings (
                image_id VARCHAR(255) PRIMARY KEY,
                dataset_id VARCHAR(255) NOT NULL,
                model VARCHAR(255) NOT NULL,
                dim INT NOT NULL,
                vector BLOB NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (dataset_id) REFERENCES datasets(id) ON DELETE CASCADE,
                FOREIGN KEY (image_id) REFERENCES dataset_images(id) ON DELETE CASCADE,
                INDEX idx_embedding_dataset (dataset_id),
                INDEX idx_embedding_model (dataset_id, model)
            )
        """)
        logger.info("✓ Table 'image_embeddings' ready")

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS embedding_revisions (
                dataset_id VARCHAR(255) PRIMARY KEY,
                revision CHAR(32) NOT NULL,
                FOREIGN KEY (dataset_id) REFERENCES datasets(id) ON DELETE CASCADE
            )
        """)

        # Evaluation runs
        #
        # One row per "evaluate this trained model against this split". The
        # aggregate JSON blobs are small and always read together; the
        # per-image detail lives in evaluation_images so the error browser can
        # filter and paginate in SQL rather than loading a whole split.
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS evaluations (
                id VARCHAR(255) PRIMARY KEY,
                job_id VARCHAR(255) NOT NULL,
                dataset_id VARCHAR(255),
                version_id VARCHAR(255) NULL,
                split VARCHAR(20) NOT NULL,
                iou_threshold FLOAT NOT NULL DEFAULT 0.5,
                conf_threshold FLOAT NOT NULL DEFAULT 0.25,
                status ENUM('pending', 'running', 'completed', 'failed') DEFAULT 'pending',
                images_evaluated INT DEFAULT 0,
                metrics JSON,
                per_class_metrics JSON,
                error_kinds JSON,
                class_confusion JSON,
                confusion_matrix JSON,
                confidence_sweep JSON,
                best_operating_point JSON,
                error_message TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (dataset_id) REFERENCES datasets(id) ON DELETE CASCADE,
                INDEX idx_evaluation_job (job_id),
                INDEX idx_evaluation_dataset (dataset_id),
                INDEX idx_evaluation_created (created_at)
            )
        """)
        logger.info("✓ Table 'evaluations' ready")

        # Dataset publications
        #
        # A public, revocable link to one frozen version. Publishing targets a
        # version rather than the live dataset on purpose: a public link has to
        # keep meaning the same thing, and the live dataset moves every time
        # somebody draws a box.
        #
        # `slug` is the whole credential for anonymous access, so it is a
        # random token rather than the version's uuid — ids appear in
        # authenticated URLs and logs, and reusing one here would turn any
        # leaked id into a public download. Deleting the version cascades, since
        # a snapshot that no longer exists cannot be served.
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS dataset_publications (
                id VARCHAR(255) PRIMARY KEY,
                slug VARCHAR(64) NOT NULL,
                dataset_id VARCHAR(255) NOT NULL,
                version_id VARCHAR(255) NOT NULL,
                title VARCHAR(255) NOT NULL,
                description TEXT,
                license VARCHAR(100) DEFAULT 'CC BY 4.0',
                status ENUM('live', 'revoked') DEFAULT 'live',
                allow_downloads BOOLEAN DEFAULT TRUE,
                formats JSON,
                view_count INT DEFAULT 0,
                download_count INT DEFAULT 0,
                published_by INT NULL,
                published_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                revoked_at TIMESTAMP NULL,
                FOREIGN KEY (dataset_id) REFERENCES datasets(id) ON DELETE CASCADE,
                FOREIGN KEY (version_id) REFERENCES dataset_versions(id) ON DELETE CASCADE,
                FOREIGN KEY (published_by) REFERENCES users(id) ON DELETE SET NULL,
                UNIQUE KEY unique_publication_slug (slug),
                INDEX idx_publication_dataset (dataset_id),
                INDEX idx_publication_status (status)
            )
        """)
        logger.info("✓ Table 'dataset_publications' ready")

        # Outbound webhooks
        #
        # `secret` is the HMAC key a receiver verifies deliveries with. It is
        # stored in the clear because signing requires the original key — it is
        # a shared secret, not a credential to be checked against — so it is
        # never returned by any read path.
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS webhooks (
                id VARCHAR(36) PRIMARY KEY,
                dataset_id VARCHAR(255) NOT NULL,
                url VARCHAR(2048) NOT NULL,
                secret VARCHAR(128) NOT NULL,
                events JSON NOT NULL,
                enabled BOOLEAN DEFAULT TRUE,
                last_status INT NULL,
                last_error VARCHAR(500) NULL,
                last_attempt_at TIMESTAMP NULL,
                consecutive_failures INT NOT NULL DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (dataset_id) REFERENCES datasets(id) ON DELETE CASCADE,
                INDEX idx_webhooks_dataset (dataset_id),
                INDEX idx_webhooks_enabled (dataset_id, enabled)
            )
        """)
        logger.info("✓ Table 'webhooks' ready")

        migrate_evaluations(connection)

        # Per-image evaluation detail
        #
        # The error-kind counts are columns rather than JSON keys so the error
        # browser can say "show me images with a wrong_class error, worst
        # precision first" as an indexed query. `details` carries the actual
        # boxes, read only when one image is opened.
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS evaluation_images (
                id INT AUTO_INCREMENT PRIMARY KEY,
                evaluation_id VARCHAR(255) NOT NULL,
                image_id VARCHAR(255) NOT NULL,
                filename VARCHAR(255),
                tp INT DEFAULT 0,
                fp INT DEFAULT 0,
                fn INT DEFAULT 0,
                precision_score FLOAT DEFAULT 0,
                recall_score FLOAT DEFAULT 0,
                n_background INT DEFAULT 0,
                n_wrong_class INT DEFAULT 0,
                n_poor_localisation INT DEFAULT 0,
                n_duplicate INT DEFAULT 0,
                n_missed INT DEFAULT 0,
                details JSON,
                FOREIGN KEY (evaluation_id) REFERENCES evaluations(id) ON DELETE CASCADE,
                UNIQUE KEY unique_evaluation_image (evaluation_id, image_id),
                INDEX idx_eval_image_eval (evaluation_id),
                INDEX idx_eval_image_quality (evaluation_id, precision_score),
                INDEX idx_eval_image_errors (evaluation_id, fp, fn)
            )
        """)
        logger.info("✓ Table 'evaluation_images' ready")

        connection.commit()
        cursor.close()

        logger.info("✅ All tables created successfully!")
        return True

    except Error as e:
        logger.error(f"✗ Error creating tables: {e}")
        return False
    finally:
        # Return the pooled connection no matter how we leave.
        if connection is not None:
            try:
                connection.close()
            except Error:
                pass


def initialize_database():
    """Initialize database and tables"""
    logger.info("🔧 Initializing MySQL database...")
    logger.info(f"📍 Host: {settings.db_host}:{settings.db_port}")
    logger.info(f"📊 Database: {settings.db_name}")

    if create_database():
        if create_tables():
            logger.info("🎉 Database initialization complete!")
            return True

    logger.error("❌ Database initialization failed!")
    return False


def check_db_connection():
    """Check if database connection is working"""
    connection = get_db_connection()
    if connection is None:
        return False
    try:
        return True
    finally:
        # Nothing here can raise today, but the close belongs in a finally so
        # it survives anyone adding a probe query above it.
        try:
            connection.close()
        except Error:
            pass


if __name__ == "__main__":
    initialize_database()

