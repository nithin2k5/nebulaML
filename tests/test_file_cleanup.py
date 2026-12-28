"""Deleting a project or an account removes its files, and nobody else's."""

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import annotations, auth, training
from app.services import storage
from app.services.database import DatasetService

ADMIN = {"id": 99, "role": "admin"}


@pytest.mark.parametrize("name", ["", ".", "..", "../other", "a/b", "/etc"])
def test_a_name_that_leaves_the_folder_is_refused(name, tmp_path):
    assert storage._folder(tmp_path, name) == []


def test_a_missing_folder_is_not_a_failure(tmp_path):
    (tmp_path / "there").mkdir()
    assert storage.remove([tmp_path / "gone", tmp_path / "there"]) == []
    assert not (tmp_path / "there").exists()


def test_a_folder_that_cannot_be_removed_is_reported(tmp_path, monkeypatch):
    def refuse(path):
        raise PermissionError(path)

    monkeypatch.setattr(storage.shutil, "rmtree", refuse)
    assert storage.remove([tmp_path]) == [tmp_path]


@pytest.fixture
def files(isolated_mysql, monkeypatch, tmp_path):
    """User 1 owns project d, user 2 owns project e. Each trained in both."""
    monkeypatch.setattr(storage, "RUNS_DIR", tmp_path / "runs")
    monkeypatch.setattr(training, "training_jobs", {})
    monkeypatch.setattr(training, "_jobs_loaded", True)
    db = isolated_mysql
    db.execute("INSERT INTO users(id,username,email,password_hash) VALUES (2,'y','y@test','-')")
    db.execute("INSERT INTO datasets(id,user_id,name,classes) VALUES ('e',2,'other','[]')")
    for project in ("d", "e"):
        db.execute("INSERT INTO dataset_versions(id,dataset_id,version_number,name) "
                   f"VALUES ('v{project}','{project}',1,'v')")
        db.execute("INSERT INTO dataset_publications(id,slug,dataset_id,version_id,title) "
                   f"VALUES ('p{project}','s{project}','{project}','v{project}','t')")
        for user in (1, 2):
            db.execute("INSERT INTO training_jobs(id,user_id,dataset_id,model_name,epochs,batch_size) "
                       f"VALUES ('{project}{user}',{user},'{project}','m',1,1)")
            (tmp_path / "runs" / f"job_{project}{user}").mkdir(parents=True)
        for folder in (f"datasets/{project}/images", f"uploads/versions/v{project}/train",
                       f"uploads/publications/s{project}"):
            (tmp_path / folder).mkdir(parents=True)
            (tmp_path / folder / "photo.jpg").write_text("x")

    def left():
        roots = ("datasets", "uploads/versions", "uploads/publications", "runs")
        return sorted(path.name for root in roots for path in (tmp_path / root).iterdir())

    return left


@pytest.mark.integration
def test_deleting_an_account_removes_only_its_files(files, isolated_mysql):
    training.training_jobs.update({
        "d1": {"user_id": 1, "dataset_id": "d", "status": "completed"},
        "e1": {"user_id": 1, "dataset_id": "e", "status": "completed"},
    })
    assert auth.delete_user(1, ADMIN) == {"message": "User deleted successfully"}
    # d2 is the other user's run, and e1 was trained on the other user's images.
    assert files() == ["e", "job_d2", "job_e1", "job_e2", "se", "ve"]
    isolated_mysql.execute("SELECT id FROM datasets")
    assert isolated_mysql.fetchall() == [("e",)]
    # e1 now belongs to the project's owner, in the database and in memory.
    isolated_mysql.execute("SELECT id, user_id FROM training_jobs ORDER BY id")
    assert isolated_mysql.fetchall() == [("d2", 2), ("e1", 2), ("e2", 2)]
    assert training.training_jobs == {"e1": {"user_id": 2, "dataset_id": "e", "status": "completed"}}


@pytest.mark.integration
def test_deleting_a_project_keeps_the_models(files):
    annotations.delete_dataset("d", {"id": 1, "role": "user"})
    assert files() == ["e", "job_d1", "job_d2", "job_e1", "job_e2", "se", "ve"]


@pytest.mark.integration
def test_a_failed_deletion_keeps_the_files(files, monkeypatch):
    before = files()
    monkeypatch.setattr(DatasetService, "delete_dataset", staticmethod(lambda _id: False))
    with pytest.raises(HTTPException):
        annotations.delete_dataset("d", {"id": 1, "role": "user"})
    assert files() == before


@pytest.mark.integration
@pytest.mark.parametrize("job", [{"user_id": 1, "dataset_id": "e"}, {"user_id": 2, "dataset_id": "d"}])
def test_an_account_with_a_run_in_progress_is_kept(files, job):
    before = files()
    training.training_jobs["busy"] = {**job, "status": "running"}
    with pytest.raises(HTTPException) as refused:
        auth.delete_user(1, ADMIN)
    assert refused.value.status_code == 409
    assert files() == before


@pytest.mark.integration
def test_an_unknown_account_is_not_found(files):
    with pytest.raises(HTTPException) as missing:
        auth.delete_user(12345, ADMIN)
    assert missing.value.status_code == 404
