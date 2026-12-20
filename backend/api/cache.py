"""JSON documents with immutable snapshots, ordered publication and explicit expiry."""
import hashlib
import json
import os
import time
from threading import Lock


def encode(value):
    return json.dumps(value, sort_keys=True, allow_nan=False, separators=(",", ":"))


def route_key(start, end, mode, *, trip_type="point_to_point", target_distance_m=None, loop_seed=None):
    identity = [start, end, mode, os.getenv("ROUTER_VERSION", "ors-v1")]
    if mode == "run":
        identity.append(os.getenv("RUN_SPEED_KMH", "8").strip() or "8")
    if trip_type == "loop":
        identity.extend(["loop", round(float(target_distance_m))])
        if loop_seed is not None:
            identity.append(int(loop_seed))
    return "ROUTE#" + hashlib.sha256(encode(identity).encode()).hexdigest()


class Cache:
    def __init__(self, table=None):
        self.table = table
        self.items = {}
        self.lock = Lock()

    def read(self, key):
        if self.table is None:
            item = self.items.get(key)
        else:
            item = self.table.get_item(Key={"pk": key}, ConsistentRead=True).get("Item")
        if item and ("expires" not in item or item["expires"] > time.time()):
            return json.loads(item["payload"])

    def write(self, key, value, **attrs):
        item = dict(pk=key, payload=encode(value), **attrs)
        if len(encode(item)) > 390000:
            raise ValueError("Document exceeds storage limit")
        if self.table is None:
            with self.lock:
                old = self.items.get(key)
                if old and "published" in attrs and old["published"] >= attrs["published"]:
                    return
                if old and key.startswith("SNAPSHOT#") and old != item:
                    raise ValueError("Snapshot ID reused")
                self.items[key] = item
            return

        kwargs = {}
        if key.startswith("SNAPSHOT#"):
            kwargs = dict(ConditionExpression="attribute_not_exists(pk) OR #p = :p",
                          ExpressionAttributeNames={"#p": "payload"},
                          ExpressionAttributeValues={":p": item["payload"]})
        if "published" in attrs:
            kwargs = dict(ConditionExpression="attribute_not_exists(pk) OR #t < :t",
                          ExpressionAttributeNames={"#t": "published"},
                          ExpressionAttributeValues={":t": attrs["published"]})
        try:
            self.table.put_item(Item=item, **kwargs)
        except self.table.meta.client.exceptions.ConditionalCheckFailedException:
            if "published" not in attrs:
                raise

    def publish(self, snapshot, timestamp):
        key = "SNAPSHOT#" + snapshot["snapshot_id"]
        self.write(key, snapshot)
        self.write("LATEST#pilot", key, published=int(timestamp * 1000000))


def connect():
    if os.getenv("SMOGLESS_LOCAL_DB"):
        from .local_cache import LocalCache
        return LocalCache(os.environ["SMOGLESS_LOCAL_DB"])
    if os.getenv("TABLE_NAME"):
        import boto3
        return Cache(boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"]))
    return Cache()
