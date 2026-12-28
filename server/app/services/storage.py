"""Finding and removing the files that belong to a project or an account.

Deleting a row cascades through the database, but nothing cascades to disk.
Call the `*_folders` functions before deleting the rows, because they look the
ids up there, and `remove` after the deletion has been committed. A failed
deletion then never leaves a project whose images are gone.
"""

import shutil
from pathlib import Path
from typing import Iterable, List

from app.core.logging import logger

DATASETS_DIR = Path("datasets")
VERSIONS_DIR = Path("uploads/versions")
PUBLICATIONS_DIR = Path("uploads/publications")
RUNS_DIR = Path(__file__).resolve().parents[2] / "runs" / "detect"


def _folder(root: Path, name: str) -> List[Path]:
    """`root/name`, unless the name would reach outside or name the root itself."""
    if not name or name in (".", "..") or Path(name).name != name:
        logger.error("Refusing to delete %r under %s", name, root)
        return []
    return [root / name]


def _column(cursor, query: str, params: tuple) -> List[str]:
    cursor.execute(query, params)
    return [row[0] for row in cursor.fetchall()]


def project_folders(cursor, dataset_id: str) -> List[Path]:
    """The project's images, its frozen versions and its published archives.

    Trained models are not included: a run outlives its project.
    """
    folders = _folder(DATASETS_DIR, dataset_id)
    for version in _column(cursor, "SELECT id FROM dataset_versions WHERE dataset_id = %s", (dataset_id,)):
        folders += _folder(VERSIONS_DIR, version)
    for slug in _column(cursor, "SELECT slug FROM dataset_publications WHERE dataset_id = %s", (dataset_id,)):
        folders += _folder(PUBLICATIONS_DIR, slug)
    return folders


def account_folders(cursor, user_id: int) -> List[Path]:
    """Everything in the account's own projects, and the runs it trained there.

    A run the account trained in somebody else's project is left alone: it was
    made from that person's images.
    """
    folders = []
    for dataset_id in _column(cursor, "SELECT id FROM datasets WHERE user_id = %s", (user_id,)):
        folders += project_folders(cursor, dataset_id)
    runs = _column(cursor, """
        SELECT j.id FROM training_jobs j LEFT JOIN datasets d ON d.id = j.dataset_id
        WHERE j.user_id = %s AND (d.id IS NULL OR d.user_id = %s)
    """, (user_id, user_id))
    for run in runs:
        folders += _folder(RUNS_DIR, f"job_{run}")
    return folders


def remove(folders: Iterable[Path]) -> List[Path]:
    """Delete the folders and return the ones that could not be deleted."""
    failed = []
    for folder in folders:
        try:
            shutil.rmtree(folder)
        except FileNotFoundError:
            continue
        except OSError as exc:
            logger.error("Could not delete %s: %s", folder, exc)
            failed.append(folder)
    return failed
