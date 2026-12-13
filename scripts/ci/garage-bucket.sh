#!/usr/bin/env bash
# CI step, web-e2e job: a single-node Garage with one bucket and one access key for
# product photographs; writes the VIETSTAR_S3_* settings to $GITHUB_ENV.
# Run by .github/workflows/ci.yml; not meant for a developer machine.
set -eo pipefail

garage_api() { docker exec -i garage /garage json-api "$@" 2>/dev/null; }
docker run --detach --name garage --publish 127.0.0.1:3900:3900 \
  --env "GARAGE_RPC_SECRET=$(openssl rand -hex 32)" --env "GARAGE_ADMIN_TOKEN=$(openssl rand -hex 32)" \
  --volume "$PWD/infra/config/garage/garage.toml:/etc/garage.toml:ro" \
  dxflrs/garage:v2.6.0 /garage server --single-node
for _ in $(seq 1 30); do
  if garage_api GetClusterHealth | jq -e '.status == "healthy"' >/dev/null; then break; fi
  sleep 1
done
garage_api GetClusterHealth | jq -e '.status == "healthy"' >/dev/null
access_key="GK$(openssl rand -hex 16)"
secret_key="$(openssl rand -hex 32)"
echo "::add-mask::$secret_key"
jq -n --arg id "$access_key" --arg secret "$secret_key" \
  '{accessKeyId: $id, secretAccessKey: $secret, name: "vietstar-e2e"}' | garage_api ImportKey - >/dev/null
bucket_id="$(echo '{"globalAlias":"vietstar-assets"}' | garage_api CreateBucket - | jq -r .id)"
jq -n --arg bucket "$bucket_id" --arg key "$access_key" \
  '{bucketId: $bucket, accessKeyId: $key, permissions: {read: true, write: true}}' | garage_api AllowBucketKey - >/dev/null
{
  echo "VIETSTAR_S3_ENDPOINT=http://127.0.0.1:3900"
  echo "VIETSTAR_S3_REGION=garage"
  echo "VIETSTAR_S3_BUCKET=vietstar-assets"
  echo "VIETSTAR_S3_ACCESS_KEY_ID=$access_key"
  echo "VIETSTAR_S3_SECRET_ACCESS_KEY=$secret_key"
} >> "$GITHUB_ENV"
