"""
Database service for dataset and annotation operations
"""

import json
import logging
from datetime import datetime
from typing import Dict, List, Optional

from mysql.connector import Error

from app.db.session import db_cursor, get_db_connection

logger = logging.getLogger(__name__)


def _decode_classes(raw) -> List[str]:
    """Decode the JSON `classes` column, tolerating a malformed row.

    This used to be a bare `json.loads` inside a block that only caught
    mysql.connector.Error, so one bad row raised JSONDecodeError straight past
    the handler and leaked the connection.
    """
    if isinstance(raw, list):
        return raw
    if not raw:
        return []
    try:
        return json.loads(raw)
    except (ValueError, TypeError):
        logger.warning("Malformed 'classes' JSON in datasets row; treating as empty")
        return []


class DatasetService:
    """Service for dataset database operations"""

    @staticmethod
    def create_dataset(dataset_id: str, name: str, classes: List[str],
                      description: str = "", user_id: Optional[int] = None) -> bool:
        """Create a new dataset in database"""
        connection = get_db_connection()
        if not connection:
            return False

        try:
            cursor = connection.cursor()
            cursor.execute("""
                INSERT INTO datasets (id, user_id, name, description, classes, total_images, annotated_images)
                VALUES (%s, %s, %s, %s, %s, %s, %s)
            """, (dataset_id, user_id, name, description, json.dumps(classes), 0, 0))
            connection.commit()
            cursor.close()
            return True
        except Error as e:
            logger.error(f"Error creating dataset: {e}")
            return False
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

    @staticmethod
    def get_dataset(dataset_id: str) -> Optional[Dict]:
        """Legacy detail response including all image rows."""
        dataset = DatasetService.get_metadata(dataset_id)
        if dataset:
            dataset["images"] = DatasetService.get_dataset_images(dataset_id)
        return dataset

    @staticmethod
    def has_image(dataset_id: str, image_id: str) -> bool:
        with db_cursor() as cursor:
            cursor.execute(
                "SELECT 1 FROM dataset_images WHERE dataset_id = %s AND id = %s",
                (dataset_id, image_id),
            )
            return cursor.fetchone() is not None

    @staticmethod
    def get_metadata(dataset_id: str) -> Optional[Dict]:
        """Load project details without joining images or annotations."""
        try:
            with db_cursor(dictionary=True) as cursor:
                cursor.execute("""
                    SELECT id, user_id, name, description, classes, total_images, annotated_images,
                           license_policy, created_at, updated_at
                    FROM datasets WHERE id = %s
                """, (dataset_id,))
                dataset = cursor.fetchone()

            if dataset:
                dataset['classes'] = _decode_classes(dataset['classes'])
            return dataset
        except (Error, RuntimeError) as e:
            logger.error(f"Error getting dataset {dataset_id}: {e}")
            return None

    @staticmethod
    def get_license_policy(dataset_id: str) -> Optional[str]:
        """The project's model licence policy, without loading its images."""
        try:
            with db_cursor() as cursor:
                cursor.execute("SELECT license_policy FROM datasets WHERE id = %s", (dataset_id,))
                row = cursor.fetchone()
            return row[0] if row else None
        except (Error, RuntimeError) as e:
            # Fail closed would block every project if the column were missing,
            # so this logs and lets the caller fall back to the default.
            logger.error(f"Error reading license policy for {dataset_id}: {e}")
            return None

    @staticmethod
    def list_datasets(user_id: Optional[int] = None) -> List[Dict]:
        """List datasets (optionally for one user) with their images attached.

        Images come back in a single batched query. This used to close the
        connection and then call get_dataset_images() once per dataset, each
        opening its own connection — listing 50 datasets meant 51 round trips.
        """
        try:
            with db_cursor(dictionary=True) as cursor:
                if user_id:
                    cursor.execute("""
                        SELECT id, user_id, name, description, classes, total_images, annotated_images,
                               created_at, updated_at
                        FROM datasets WHERE user_id = %s
                        ORDER BY created_at DESC
                    """, (user_id,))
                else:
                    cursor.execute("""
                        SELECT id, user_id, name, description, classes, total_images, annotated_images,
                               created_at, updated_at
                        FROM datasets
                        ORDER BY created_at DESC
                    """)
                datasets = cursor.fetchall()

            images_by_dataset = DatasetService.get_images_for_datasets(
                [d["id"] for d in datasets]
            )
            for dataset in datasets:
                dataset['classes'] = _decode_classes(dataset['classes'])
                dataset['images'] = images_by_dataset.get(dataset['id'], [])

            return datasets
        except (Error, RuntimeError) as e:
            logger.error(f"Error listing datasets: {e}")
            return []

    # Shared by get_dataset_images() and the batched list path below.
    _IMAGE_COLUMNS = """
        SELECT di.dataset_id, di.id, di.filename, di.original_name, di.path,
               di.annotated, di.split, di.uploaded_at,
               COALESCE(a.status, CASE WHEN di.annotated = TRUE THEN 'annotated' ELSE 'unlabeled' END) AS status
        FROM dataset_images di
        LEFT JOIN annotations a ON di.dataset_id = a.dataset_id AND di.id = a.image_id
    """

    @staticmethod
    def get_images_for_datasets(dataset_ids: List[str]) -> Dict[str, List[Dict]]:
        """Fetch images for many datasets in one query, grouped by dataset_id."""
        if not dataset_ids:
            return {}

        placeholders = ",".join(["%s"] * len(dataset_ids))
        grouped: Dict[str, List[Dict]] = {ds_id: [] for ds_id in dataset_ids}
        try:
            with db_cursor(dictionary=True) as cursor:
                cursor.execute(
                    DatasetService._IMAGE_COLUMNS + f"""
                        WHERE di.dataset_id IN ({placeholders})
                        ORDER BY di.dataset_id, di.uploaded_at ASC
                    """,
                    tuple(dataset_ids),
                )
                for row in cursor.fetchall():
                    grouped.setdefault(row.pop("dataset_id"), []).append(row)
            return grouped
        except (Error, RuntimeError) as e:
            logger.error(f"Error batch-fetching dataset images: {e}")
            return grouped

    @staticmethod
    def update_dataset(dataset_id: str, **kwargs) -> bool:
        """Update dataset fields"""
        connection = get_db_connection()
        if not connection:
            return False

        try:
            cursor = connection.cursor()
            updates = []
            values = []

            if 'name' in kwargs:
                updates.append("name = %s")
                values.append(kwargs['name'])
            if 'description' in kwargs:
                updates.append("description = %s")
                values.append(kwargs['description'])
            if 'classes' in kwargs:
                updates.append("classes = %s")
                values.append(json.dumps(kwargs['classes']))
            if 'license_policy' in kwargs:
                updates.append("license_policy = %s")
                values.append(kwargs['license_policy'])

            if updates:
                updates.append("updated_at = CURRENT_TIMESTAMP")
                values.append(dataset_id)
                query = f"UPDATE datasets SET {', '.join(updates)} WHERE id = %s"
                cursor.execute(query, values)
                connection.commit()

            cursor.close()
            return True
        except Error as e:
            logger.error(f"Error updating dataset: {e}")
            return False
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

    @staticmethod
    def delete_dataset(dataset_id: str) -> bool:
        """Delete dataset and all related data"""
        connection = get_db_connection()
        if not connection:
            return False

        try:
            cursor = connection.cursor()
            cursor.execute("DELETE FROM datasets WHERE id = %s", (dataset_id,))
            connection.commit()
            cursor.close()
            return True
        except Error as e:
            logger.error(f"Error deleting dataset: {e}")
            return False
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

    @staticmethod
    def add_image(dataset_id: str, image_id: str, filename: str,
                  original_name: str, path: str) -> bool:
        try:
            DatasetService.insert_images(dataset_id, [{
                "id": image_id, "filename": filename, "original_name": original_name, "path": path,
            }])
            return True
        except (Error, RuntimeError) as e:
            logger.error(f"Error adding image: {e}")
            return False

    @staticmethod
    def insert_images(dataset_id: str, images: List[Dict]) -> None:
        """Commit new images, optional labels and counters together."""
        if not images:
            return
        with db_cursor(commit=True) as cursor:
            labeled = sum(bool(img.get("boxes")) for img in images)
            cursor.execute("""
                UPDATE datasets SET total_images = total_images + %s,
                    annotated_images = annotated_images + %s WHERE id = %s
            """, (len(images), labeled, dataset_id))
            for start in range(0, len(images), 100):
                batch = images[start:start + 100]
                cursor.executemany("""
                    INSERT INTO dataset_images
                        (id, dataset_id, filename, original_name, path, annotated)
                    VALUES (%s, %s, %s, %s, %s, %s)
                """, [(img["id"], dataset_id, img["filename"], img["original_name"],
                       img["path"], bool(img.get("boxes"))) for img in batch])
                annotations = [
                    (f"{dataset_id}_{img['id']}", dataset_id, img["id"], img["filename"],
                     img["width"], img["height"], json.dumps(img["boxes"]))
                    for img in batch if img.get("boxes")
                ]
                if annotations:
                    cursor.executemany("""
                        INSERT INTO annotations
                            (id, dataset_id, image_id, image_name, width, height, boxes)
                        VALUES (%s, %s, %s, %s, %s, %s, %s)
                    """, annotations)

    @staticmethod
    def delete_image(dataset_id: str, image_id: str) -> bool:
        """Delete image from dataset database"""
        connection = get_db_connection()
        if not connection:
            return False

        try:
            cursor = connection.cursor(dictionary=True)

            # Delete from dataset_images
            cursor.execute("DELETE FROM dataset_images WHERE id = %s AND dataset_id = %s", (image_id, dataset_id))

            # Delete from annotations
            annotation_id = f"{dataset_id}_{image_id}"
            cursor.execute("DELETE FROM annotations WHERE id = %s", (annotation_id,))

            connection.commit()

            # Update counts
            cursor.execute("""
                UPDATE datasets
                SET total_images = (SELECT COUNT(*) FROM dataset_images WHERE dataset_id = %s),
                    annotated_images = (SELECT COUNT(*) FROM dataset_images WHERE dataset_id = %s AND annotated = TRUE),
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = %s
            """, (dataset_id, dataset_id, dataset_id))
            connection.commit()

            cursor.close()
            return True
        except Error as e:
            logger.error(f"Error deleting image: {e}")
            return False
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

    @staticmethod
    def get_dataset_images(dataset_id: str) -> List[Dict]:
        """Get all images for one dataset."""
        return DatasetService.get_images_for_datasets([dataset_id]).get(dataset_id, [])

    @staticmethod
    def get_unannotated_images(dataset_id: str) -> List[Dict]:
        """Get all unannotated images for a dataset"""
        connection = get_db_connection()
        if not connection:
            return []

        try:
            cursor = connection.cursor(dictionary=True)
            cursor.execute("""
                SELECT di.id, di.filename, di.original_name, di.path, di.annotated, di.split, di.uploaded_at,
                       COALESCE(a.status, 'unlabeled') AS status
                FROM dataset_images di
                LEFT JOIN annotations a ON di.dataset_id = a.dataset_id AND di.id = a.image_id
                WHERE di.dataset_id = %s
                  AND (di.annotated = FALSE OR di.annotated IS NULL OR di.annotated = 0 OR a.status = 'unlabeled')
                ORDER BY di.uploaded_at ASC
            """, (dataset_id,))
            images = cursor.fetchall()
            cursor.close()
            return images
        except Error as e:
            logger.error(f"Error getting unannotated images: {e}")
            return []
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

    @staticmethod
    def update_image_split(dataset_id: str, image_id: str, split: Optional[str]) -> bool:
        """Update image split assignment"""
        connection = get_db_connection()
        if not connection:
            return False

        try:
            cursor = connection.cursor()
            cursor.execute("""
                UPDATE dataset_images
                SET split = %s
                WHERE id = %s AND dataset_id = %s
            """, (split, image_id, dataset_id))
            connection.commit()

            cursor.execute("""
                UPDATE datasets SET updated_at = CURRENT_TIMESTAMP WHERE id = %s
            """, (dataset_id,))
            connection.commit()

            cursor.close()
            return True
        except Error as e:
            logger.error(f"Error updating image split: {e}")
            return False
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

    @staticmethod
    def mark_image_annotated(dataset_id: str, image_id: str, annotated: bool = True) -> bool:
        """Mark image as annotated"""
        connection = get_db_connection()
        if not connection:
            return False

        try:
            cursor = connection.cursor()
            cursor.execute("""
                UPDATE dataset_images
                SET annotated = %s
                WHERE id = %s AND dataset_id = %s
            """, (annotated, image_id, dataset_id))
            connection.commit()

            # Update annotated_images count
            cursor.execute("""
                UPDATE datasets
                SET annotated_images = (SELECT COUNT(*) FROM dataset_images WHERE dataset_id = %s AND annotated = TRUE),
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = %s
            """, (dataset_id, dataset_id))
            connection.commit()

            cursor.close()
            return True
        except Error as e:
            logger.error(f"Error marking image annotated: {e}")
            return False
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass


class AnnotationService:
    """Service for annotation database operations"""

    @staticmethod
    def save_annotation(annotation_id: str, dataset_id: str, image_id: str,
                       image_name: str, width: int, height: int, boxes: List[Dict],
                       split: Optional[str] = None, status: str = "annotated",
                       annotation_type: str = "detection") -> bool:
        """Save annotation to database"""
        connection = get_db_connection()
        if not connection:
            return False

        try:
            cursor = connection.cursor()
            # Check if annotation exists
            cursor.execute("SELECT id FROM annotations WHERE id = %s", (annotation_id,))
            exists = cursor.fetchone()

            if exists:
                # Update existing
                cursor.execute("""
                    UPDATE annotations
                    SET boxes = %s, width = %s, height = %s, split = %s, status = %s, updated_at = CURRENT_TIMESTAMP
                    WHERE id = %s
                """, (json.dumps(boxes), width, height, split, status, annotation_id))
            else:
                # Insert new
                cursor.execute("""
                    INSERT INTO annotations (id, dataset_id, image_id, image_name, width, height, boxes, split, status)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                """, (annotation_id, dataset_id, image_id, image_name, width, height, json.dumps(boxes), split, status))

            connection.commit()

            # Only mark as annotated when the image actually has labels
            is_annotated = len(boxes) > 0 and status not in ("unlabeled",)
            DatasetService.mark_image_annotated(dataset_id, image_id, is_annotated)

            # Update image split if provided
            if split:
                DatasetService.update_image_split(dataset_id, image_id, split)

            cursor.close()
            return True
        except Error as e:
            logger.error(f"Error saving annotation: {e}")
            return False
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

    @staticmethod
    def get_annotation(dataset_id: str, image_id: str) -> Optional[Dict]:
        """Get annotation for an image"""
        connection = get_db_connection()
        if not connection:
            return None

        try:
            cursor = connection.cursor(dictionary=True)
            annotation_id = f"{dataset_id}_{image_id}"
            cursor.execute("""
                SELECT id, dataset_id, image_id, image_name, width, height, boxes, split, status, created_at, updated_at
                FROM annotations
                WHERE id = %s
            """, (annotation_id,))
            annotation = cursor.fetchone()
            cursor.close()

            if annotation:
                annotation['boxes'] = json.loads(annotation['boxes'])
            return annotation
        except Error as e:
            logger.error(f"Error getting annotation: {e}")
            return None
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

    @staticmethod
    def get_all_dataset_annotations(dataset_id: str) -> List[Dict]:
        """Get all annotations for a dataset"""
        connection = get_db_connection()
        if not connection:
            return []

        try:
            cursor = connection.cursor(dictionary=True)
            cursor.execute("""
                SELECT image_id, boxes
                FROM annotations
                WHERE dataset_id = %s
            """, (dataset_id,))
            annotations = cursor.fetchall()
            cursor.close()

            for ann in annotations:
                ann['boxes'] = json.loads(ann['boxes']) if ann['boxes'] else []
            return annotations
        except Error as e:
            logger.error(f"Error getting all dataset annotations: {e}")
            return []
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

    @staticmethod
    def get_dataset_stats(dataset_id: str) -> Dict:
        """Get dataset statistics"""
        connection = get_db_connection()
        if not connection:
            return {}

        try:
            cursor = connection.cursor(dictionary=True)

            # Get dataset info
            cursor.execute("""
                SELECT name, classes FROM datasets WHERE id = %s
            """, (dataset_id,))
            dataset = cursor.fetchone()

            if not dataset:
                return {}

            classes = json.loads(dataset['classes'])

            # Get image counts
            cursor.execute("""
                SELECT
                    COUNT(*) as total_images,
                    SUM(CASE WHEN annotated = TRUE THEN 1 ELSE 0 END) as annotated_images
                FROM dataset_images
                WHERE dataset_id = %s
            """, (dataset_id,))
            counts = cursor.fetchone()

            # Get split counts
            cursor.execute("""
                SELECT split, COUNT(*) as count
                FROM dataset_images
                WHERE dataset_id = %s AND split IS NOT NULL
                GROUP BY split
            """, (dataset_id,))
            split_counts = {row['split']: row['count'] for row in cursor.fetchall()}

            # Get class counts from annotations
            cursor.execute("""
                SELECT boxes FROM annotations WHERE dataset_id = %s
            """, (dataset_id,))
            all_boxes = []
            for row in cursor.fetchall():
                boxes = json.loads(row['boxes'])
                all_boxes.extend(boxes)

            class_counts = dict.fromkeys(classes, 0)
            for box in all_boxes:
                class_name = box.get('class_name', '')
                if class_name in class_counts:
                    class_counts[class_name] += 1

            cursor.close()

            return {
                "dataset_id": dataset_id,
                "name": dataset['name'],
                "total_images": counts['total_images'] or 0,
                "annotated_images": counts['annotated_images'] or 0,
                "unannotated_images": (counts['total_images'] or 0) - (counts['annotated_images'] or 0),
                "total_classes": len(classes),
                "class_counts": class_counts,
                "split_counts": split_counts,
                "completion_percentage": (
                    (counts['annotated_images'] or 0) / (counts['total_images'] or 1) * 100
                    if counts['total_images'] else 0
                )
            }
        except Error as e:
            logger.error(f"Error getting dataset stats: {e}")
            return {}
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

class DatasetVersionService:
    """Service for dataset version database operations"""

    @staticmethod
    def create_version(version_id: str, dataset_id: str, version_number: int,
                       name: str = "", preprocessing: Dict = None,
                       augmentations: Dict = None, yaml_path: str = "",
                       task: str = "detect") -> bool:
        """Create a new dataset version snapshot"""
        if preprocessing is None:
            preprocessing = {}
        if augmentations is None:
            augmentations = {}

        connection = get_db_connection()
        if not connection:
            return False

        try:
            cursor = connection.cursor()
            cursor.execute("""
                INSERT INTO dataset_versions (id, dataset_id, version_number, name, preprocessing, augmentations, total_images, yaml_path, task)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
            """, (version_id, dataset_id, version_number, name, json.dumps(preprocessing), json.dumps(augmentations), 0, yaml_path, task))
            connection.commit()
            cursor.close()
            return True
        except Error as e:
            logger.error(f"Error creating dataset version: {e}")
            return False
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

    @staticmethod
    def delete_version(version_id: str) -> bool:
        """Remove a version row; its snapshot images go with it (ON DELETE CASCADE)."""
        try:
            with db_cursor(commit=True) as cursor:
                cursor.execute("DELETE FROM dataset_versions WHERE id = %s", (version_id,))
            return True
        except (Error, RuntimeError) as e:
            logger.error(f"Error deleting dataset version {version_id}: {e}")
            return False

    @staticmethod
    def add_version_image(image_id: str, version_id: str, original_image_id: str,
                          filename: str, path: str, width: int, height: int, split: str = "train", boxes: List[Dict] = None) -> bool:
        """Add an immutable processed image to a specific version"""
        if boxes is None:
            boxes = []
        connection = get_db_connection()
        if not connection:
            return False

        try:
            cursor = connection.cursor()
            cursor.execute("""
                INSERT INTO dataset_version_images (id, version_id, original_image_id, filename, path, split, width, height, boxes)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
            """, (image_id, version_id, original_image_id, filename, path, split, width, height, json.dumps(boxes)))
            connection.commit()

            # Update total_images count
            cursor.execute("""
                UPDATE dataset_versions
                SET total_images = (SELECT COUNT(*) FROM dataset_version_images WHERE version_id = %s)
                WHERE id = %s
            """, (version_id, version_id))
            connection.commit()

            cursor.close()
            return True
        except Error as e:
            logger.error(f"Error adding version image: {e}")
            return False
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

    @staticmethod
    def get_version(version_id: str) -> Optional[Dict]:
        """Get dataset version by ID including images"""
        connection = get_db_connection()
        if not connection:
            return None

        try:
            cursor = connection.cursor(dictionary=True)
            cursor.execute("""
                SELECT id, dataset_id, version_number, name, preprocessing, augmentations, total_images, yaml_path, task, created_at
                FROM dataset_versions WHERE id = %s
            """, (version_id,))
            version = cursor.fetchone()

            if version:
                version['preprocessing'] = json.loads(version['preprocessing']) if version['preprocessing'] else {}
                version['augmentations'] = json.loads(version['augmentations']) if version['augmentations'] else {}

                cursor.execute("""
                    SELECT id, original_image_id, filename, path, split, width, height, boxes, created_at
                    FROM dataset_version_images WHERE version_id = %s
                """, (version_id,))
                images = cursor.fetchall()
                for img in images:
                    img['boxes'] = json.loads(img['boxes']) if img['boxes'] else []
                version['images'] = images

            cursor.close()
            return version
        except Error as e:
            logger.error(f"Error getting dataset version: {e}")
            return None
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

    @staticmethod
    def list_dataset_versions(dataset_id: str) -> List[Dict]:
        """List all versions for a specific dataset"""
        connection = get_db_connection()
        if not connection:
            return []

        try:
            cursor = connection.cursor(dictionary=True)
            cursor.execute("""
                SELECT id, dataset_id, version_number, name, preprocessing, augmentations, total_images, yaml_path, task, created_at
                FROM dataset_versions WHERE dataset_id = %s ORDER BY version_number ASC
            """, (dataset_id,))
            versions = cursor.fetchall()
            cursor.close()

            for v in versions:
                v['preprocessing'] = json.loads(v['preprocessing']) if v['preprocessing'] else {}
                v['augmentations'] = json.loads(v['augmentations']) if v['augmentations'] else {}
            return versions
        except Error as e:
            logger.error(f"Error listing dataset versions: {e}")
            return []
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass


class TrainingJobService:
    """Persist training job state to the training_jobs table so restarts don't lose history."""

    @staticmethod
    def upsert_job(job_id: str, data: dict) -> bool:
        connection = get_db_connection()
        if not connection:
            return False
        try:
            cursor = connection.cursor()
            config = data.get("config", {})
            cursor.execute("""
                INSERT INTO training_jobs
                    (id, user_id, dataset_id, model_name, status, progress, epochs, batch_size, config, results, error_message, created_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON DUPLICATE KEY UPDATE
                    user_id      = COALESCE(user_id, VALUES(user_id)),
                    status       = VALUES(status),
                    progress     = VALUES(progress),
                    config       = VALUES(config),
                    results      = VALUES(results),
                    error_message = VALUES(error_message)
            """, (
                job_id,
                # Ownership was never written, so every row had user_id NULL:
                # after a restart each job reloaded as admin-only, and the
                # models endpoints (which resolve a run's owner from this
                # column) hid every user's own trained models from them.
                data.get("user_id"),
                data.get("dataset_id"),
                config.get("model_name", ""),
                data.get("status", "pending"),
                int(float(data.get("progress", 0))),
                config.get("epochs", 0),
                config.get("batch_size", 16),
                json.dumps(config),
                json.dumps(data.get("results")) if data.get("results") else None,
                data.get("error"),
                data.get("created_at", datetime.now().isoformat()),
            ))
            connection.commit()
            cursor.close()
            return True
        except Error as e:
            logger.error(f"Error upserting training job: {e}")
            return False
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

    @staticmethod
    def get_job_owner(job_id: str) -> Optional[int]:
        """Return the user_id that owns a job, or None if unknown.

        Trained models live at runs/detect/job_<job_id>, so this is what lets
        the models endpoints answer "whose model is this?" — the filesystem
        carries no ownership of its own.
        """
        try:
            with db_cursor(dictionary=True) as cursor:
                cursor.execute(
                    "SELECT user_id FROM training_jobs WHERE id = %s", (job_id,)
                )
                row = cursor.fetchone()
            return row["user_id"] if row else None
        except (Error, RuntimeError) as e:
            logger.error(f"Error resolving owner for job {job_id}: {e}")
            return None

    @staticmethod
    def get_job_dataset(job_id: str) -> Optional[str]:
        """The dataset a job trained on, or None if unknown."""
        try:
            with db_cursor(dictionary=True) as cursor:
                cursor.execute(
                    "SELECT dataset_id FROM training_jobs WHERE id = %s", (job_id,)
                )
                row = cursor.fetchone()
            return row["dataset_id"] if row else None
        except (Error, RuntimeError) as e:
            logger.error(f"Error resolving dataset for job {job_id}: {e}")
            return None

    @staticmethod
    def get_job_ids_visible_to(user_id: int) -> set:
        """Jobs a user started, plus every job on a project they belong to.

        Project membership is what grants access everywhere else; a job that
        only its creator could see hid an admin's run from their own team.
        """
        try:
            with db_cursor(dictionary=True) as cursor:
                cursor.execute(
                    """
                    SELECT id FROM training_jobs
                    WHERE user_id = %s
                       OR dataset_id IN (SELECT id FROM datasets WHERE user_id = %s)
                       OR dataset_id IN (
                           SELECT dataset_id FROM project_members WHERE user_id = %s
                       )
                    """,
                    (user_id, user_id, user_id),
                )
                return {row["id"] for row in cursor.fetchall()}
        except (Error, RuntimeError) as e:
            logger.error(f"Error listing visible jobs for user {user_id}: {e}")
            return set()

    @staticmethod
    def delete_job(job_id: str) -> bool:
        """Remove a job row. Without this a deleted job came back on restart."""
        try:
            with db_cursor(commit=True) as cursor:
                cursor.execute("DELETE FROM training_jobs WHERE id = %s", (job_id,))
            return True
        except (Error, RuntimeError) as e:
            logger.error(f"Error deleting training job {job_id}: {e}")
            return False

    @staticmethod
    def get_job_ids_for_user(user_id: int) -> set:
        """Every job id belonging to a user, for filtering model listings."""
        try:
            with db_cursor(dictionary=True) as cursor:
                cursor.execute(
                    "SELECT id FROM training_jobs WHERE user_id = %s", (user_id,)
                )
                return {row["id"] for row in cursor.fetchall()}
        except (Error, RuntimeError) as e:
            logger.error(f"Error listing jobs for user {user_id}: {e}")
            return set()

    @staticmethod
    def load_all_jobs() -> dict:
        """Load all persisted jobs as the in-memory dict format used by training.py.

        Extended fields stored inside the results JSON blob are unpacked back to
        the top-level dict so callers can access them without special handling.
        """
        connection = get_db_connection()
        if not connection:
            return {}
        try:
            cursor = connection.cursor(dictionary=True)
            cursor.execute("""
                SELECT id, user_id, dataset_id, model_name, status, progress, epochs, batch_size,
                       config, results, error_message, created_at
                FROM training_jobs
                ORDER BY created_at ASC
            """)
            rows = cursor.fetchall()
            cursor.close()
            jobs = {}
            for row in rows:
                config_data = json.loads(row["config"]) if row["config"] else {}
                results_data = json.loads(row["results"]) if row["results"] else {}

                job = {
                    "user_id": row["user_id"],
                    "status": row["status"],
                    "progress": row["progress"],
                    "dataset_id": row["dataset_id"],
                    "config": config_data,
                    "error": row["error_message"],
                    "created_at": row["created_at"].isoformat() if row["created_at"] else None,
                    # Restore extended runtime fields from results blob
                    "metrics": results_data.get("metrics", {}),
                    "model_path": results_data.get("model_path", ""),
                    "per_class_metrics": results_data.get("per_class_metrics", []),
                    "confusion_matrix_path": results_data.get("confusion_matrix_path"),
                    "current_epoch": results_data.get("current_epoch", 0),
                    "version_id": results_data.get("version_id"),
                    "cancel_requested": False,
                }
                jobs[row["id"]] = job
            return jobs
        except Error as e:
            logger.error(f"Error loading training jobs: {e}")
            return {}
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass


class QualitySnapshotService:
    """Service for persisting and retrieving dataset quality analysis snapshots"""

    # Fields stored in list columns that we truncate before persisting to keep row size manageable
    _TRUNCATE_FIELDS = (
        "blurry_images", "dark_images", "overexposed_images", "low_contrast_images",
        "corrupt_images", "duplicate_images", "near_duplicate_images",
        "label_mismatches", "invalid_boxes", "empty_annotations",
        "invalid_class_ids", "boxes_out_of_bounds", "structure_issues",
        "warnings", "recommendations",
    )
    _MAX_LIST_LEN = 50

    @classmethod
    def _slim_snapshot(cls, analysis_dict: Dict) -> str:
        """Trim long list fields before JSON serialisation."""
        slim = dict(analysis_dict)
        for key in cls._TRUNCATE_FIELDS:
            if isinstance(slim.get(key), list) and len(slim[key]) > cls._MAX_LIST_LEN:
                slim[key] = slim[key][: cls._MAX_LIST_LEN]
        return json.dumps(slim, default=str)

    @staticmethod
    def save_snapshot(dataset_id: str, analysis_dict: Dict) -> bool:
        """Persist a quality analysis run to the database."""
        connection = get_db_connection()
        if not connection:
            return False
        try:
            cursor = connection.cursor()
            near_dup_count = len(analysis_dict.get("near_duplicate_images") or [])
            blurry_count = (analysis_dict.get("image_quality_flags") or {}).get("blurry", 0)
            slim_json = QualitySnapshotService._slim_snapshot(analysis_dict)
            cursor.execute(
                """
                INSERT INTO dataset_quality_snapshots
                    (dataset_id, overall_quality_score, class_balance_score,
                     label_accuracy_score, iou_consistency_score,
                     total_images, annotated_images,
                     duplicate_count, near_duplicate_count, corrupt_count, blurry_count,
                     full_snapshot)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    dataset_id,
                    analysis_dict.get("overall_quality_score", 0),
                    analysis_dict.get("class_balance_score", 0),
                    analysis_dict.get("label_accuracy_score", 0),
                    analysis_dict.get("iou_consistency_score", 0),
                    analysis_dict.get("total_images", 0),
                    analysis_dict.get("annotated_images", 0),
                    len(analysis_dict.get("duplicate_images") or []),
                    near_dup_count,
                    len(analysis_dict.get("corrupt_images") or []),
                    blurry_count,
                    slim_json,
                ),
            )
            connection.commit()
            cursor.close()
            return True
        except Error as e:
            logger.error(f"Error saving quality snapshot: {e}")
            return False
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

    @staticmethod
    def get_history(dataset_id: str, limit: int = 30) -> List[Dict]:
        """Return last N snapshots for a dataset ordered oldest-first (for trend charts)."""
        connection = get_db_connection()
        if not connection:
            return []
        try:
            cursor = connection.cursor(dictionary=True)
            cursor.execute(
                """
                SELECT id, overall_quality_score, class_balance_score,
                       label_accuracy_score, iou_consistency_score,
                       total_images, annotated_images,
                       duplicate_count, near_duplicate_count, corrupt_count, blurry_count,
                       created_at
                FROM dataset_quality_snapshots
                WHERE dataset_id = %s
                ORDER BY created_at ASC
                LIMIT %s
                """,
                (dataset_id, limit),
            )
            rows = cursor.fetchall()
            cursor.close()
            result = []
            for row in rows:
                row["created_at"] = row["created_at"].isoformat() if row["created_at"] else None
                result.append(dict(row))
            return result
        except Error as e:
            logger.error(f"Error fetching quality history: {e}")
            return []
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

    @staticmethod
    def get_latest_snapshot(dataset_id: str) -> Optional[Dict]:
        """Return the most recent full snapshot for a dataset."""
        connection = get_db_connection()
        if not connection:
            return None
        try:
            cursor = connection.cursor(dictionary=True)
            cursor.execute(
                """
                SELECT full_snapshot
                FROM dataset_quality_snapshots
                WHERE dataset_id = %s
                ORDER BY created_at DESC
                LIMIT 1
                """,
                (dataset_id,),
            )
            row = cursor.fetchone()
            cursor.close()
            if row and row.get("full_snapshot"):
                return json.loads(row["full_snapshot"])
            return None
        except Error as e:
            logger.error(f"Error fetching latest quality snapshot: {e}")
            return None
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass


class AutoRetrainConfigService:
    """Persist auto-retrain configurations and annotation counters to MySQL."""

    @staticmethod
    def get_config(dataset_id: str) -> Dict:
        """Return config for a dataset, or sensible defaults if not found."""
        connection = get_db_connection()
        if not connection:
            return {"enabled": False, "min_new_annotations": 50, "annotations_since_last_train": 0}
        try:
            cursor = connection.cursor(dictionary=True)
            cursor.execute(
                "SELECT * FROM auto_retrain_configs WHERE dataset_id = %s",
                (dataset_id,)
            )
            row = cursor.fetchone()
            cursor.close()
            if row:
                return {
                    "enabled": bool(row["enabled"]),
                    "min_new_annotations": row["min_new_annotations"],
                    "annotations_since_last_train": row["annotations_since_last_train"],
                    "last_triggered_at": row["last_triggered_at"].isoformat() if row.get("last_triggered_at") else None,
                }
            return {"enabled": False, "min_new_annotations": 50, "annotations_since_last_train": 0}
        except Error as e:
            logger.error(f"Error fetching auto-retrain config: {e}")
            return {"enabled": False, "min_new_annotations": 50, "annotations_since_last_train": 0}
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

    @staticmethod
    def upsert_config(dataset_id: str, enabled: bool, min_new_annotations: int) -> bool:
        """Create or update auto-retrain config (resets annotation counter when re-enabled)."""
        connection = get_db_connection()
        if not connection:
            return False
        try:
            cursor = connection.cursor()
            cursor.execute(
                """
                INSERT INTO auto_retrain_configs (dataset_id, enabled, min_new_annotations, annotations_since_last_train)
                VALUES (%s, %s, %s, 0)
                ON DUPLICATE KEY UPDATE
                    enabled = VALUES(enabled),
                    min_new_annotations = VALUES(min_new_annotations)
                """,
                (dataset_id, enabled, min_new_annotations)
            )
            connection.commit()
            cursor.close()
            return True
        except Error as e:
            logger.error(f"Error upserting auto-retrain config: {e}")
            return False
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

    @staticmethod
    def increment_annotation_count(dataset_id: str) -> int:
        """Increment the annotation counter and return the new count.
        Returns -1 if the dataset has no config or auto-retrain is disabled."""
        connection = get_db_connection()
        if not connection:
            return -1
        try:
            cursor = connection.cursor(dictionary=True)
            # Only increment if auto-retrain is enabled for this dataset
            cursor.execute(
                """
                UPDATE auto_retrain_configs
                SET annotations_since_last_train = annotations_since_last_train + 1
                WHERE dataset_id = %s AND enabled = TRUE
                """,
                (dataset_id,)
            )
            if cursor.rowcount == 0:
                cursor.close()
                return -1  # not enabled / not configured
            connection.commit()
            # Fetch new count
            cursor.execute(
                "SELECT annotations_since_last_train FROM auto_retrain_configs WHERE dataset_id = %s",
                (dataset_id,)
            )
            row = cursor.fetchone()
            cursor.close()
            return row["annotations_since_last_train"] if row else -1
        except Error as e:
            logger.error(f"Error incrementing annotation count: {e}")
            return -1
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

    @staticmethod
    def reset_annotation_count(dataset_id: str) -> bool:
        """Reset the counter and record last trigger timestamp after a retrain fires."""
        connection = get_db_connection()
        if not connection:
            return False
        try:
            cursor = connection.cursor()
            cursor.execute(
                """
                UPDATE auto_retrain_configs
                SET annotations_since_last_train = 0, last_triggered_at = NOW()
                WHERE dataset_id = %s
                """,
                (dataset_id,)
            )
            connection.commit()
            cursor.close()
            return True
        except Error as e:
            logger.error(f"Error resetting annotation count: {e}")
            return False
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

class ApiKeyService:
    """Service for managing permanent API keys"""

    @staticmethod
    def create_api_key(key_id: str, user_id: int, name: str, key_hash: str) -> bool:
        connection = get_db_connection()
        if not connection:
            return False

        try:
            cursor = connection.cursor()
            cursor.execute("""
                INSERT INTO api_keys (id, user_id, name, key_hash)
                VALUES (%s, %s, %s, %s)
            """, (key_id, user_id, name, key_hash))
            connection.commit()
            cursor.close()
            return True
        except Exception as e:
            logger.error(f"Error creating API key: {e}")
            return False
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

    @staticmethod
    def get_user_api_keys(user_id: int) -> list:
        connection = get_db_connection()
        if not connection:
            return []

        try:
            cursor = connection.cursor(dictionary=True)
            cursor.execute("""
                SELECT id, name, created_at, last_used_at
                FROM api_keys
                WHERE user_id = %s
                ORDER BY created_at DESC
            """, (user_id,))
            keys = cursor.fetchall()
            cursor.close()
            return keys
        except Exception as e:
            logger.error(f"Error getting API keys: {e}")
            return []
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

    @staticmethod
    def get_api_key_by_hash(key_hash: str) -> dict:
        connection = get_db_connection()
        if not connection:
            return None

        try:
            cursor = connection.cursor(dictionary=True)
            cursor.execute("""
                SELECT id, user_id, name, key_hash, created_at, last_used_at
                FROM api_keys
                WHERE key_hash = %s
            """, (key_hash,))
            key = cursor.fetchone()

            if key:
                # Update last_used_at
                cursor.execute("""
                    UPDATE api_keys SET last_used_at = CURRENT_TIMESTAMP WHERE id = %s
                """, (key['id'],))
                connection.commit()

            cursor.close()
            return key
        except Exception as e:
            logger.error(f"Error fetching API key by hash: {e}")
            return None
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass

    @staticmethod
    def delete_api_key(key_id: str, user_id: int) -> bool:
        connection = get_db_connection()
        if not connection:
            return False

        try:
            cursor = connection.cursor()
            cursor.execute("""
                DELETE FROM api_keys WHERE id = %s AND user_id = %s
            """, (key_id, user_id))
            affected = cursor.rowcount
            connection.commit()
            cursor.close()
            return affected > 0
        except Exception as e:
            logger.error(f"Error deleting API key: {e}")
            return False
        finally:
            # Return the pooled connection no matter how we leave.
            if connection is not None:
                try:
                    connection.close()
                except Error:
                    pass
