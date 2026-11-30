import os
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent.parent
DATA = Path(os.environ.get("WALKEARTH_DATA", ROOT / "backend" / ".data"))
DATABASE_URL = os.environ.get("DATABASE_URL", "postgresql://walkearth:walkearth-local@127.0.0.1:55432/walkearth")
PUBLIC_BASE = os.environ.get("PUBLIC_OBJECT_BASE_URL", "/route-files").rstrip("/")


def object_url(key):
    return f"{PUBLIC_BASE}/{quote(key, safe='/')}"


def put_object(key, data, content_type, *, public):
    endpoint = os.environ.get("R2_ENDPOINT_URL")
    if not endpoint:
        destination = DATA / ("public" if public else "private") / key
        destination.parent.mkdir(parents=True, exist_ok=True)
        temporary = destination.with_name(destination.name + f".{os.getpid()}.tmp")
        temporary.write_bytes(data)
        temporary.replace(destination)
        return
    import boto3

    bucket = os.environ["R2_PUBLIC_BUCKET" if public else "R2_PRIVATE_BUCKET"]
    client = boto3.client("s3", endpoint_url=endpoint, region_name="auto")
    options = {"CacheControl": "public, max-age=31536000, immutable"} if public else {}
    if public and key.startswith("tracks/"):
        options["ContentDisposition"] = f'attachment; filename="{key.split("/")[1]}.{key.rsplit(".", 1)[1]}"'
    client.put_object(Bucket=bucket, Key=key, Body=data, ContentType=content_type, **options)
