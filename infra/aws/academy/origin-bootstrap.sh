#!/bin/bash
# Append after the five exported release variables in EC2 shell user-data.
set -Eeuo pipefail
[[ $EUID -eq 0 ]]
[[ ${SOURCE_REVISION:?} =~ ^[a-f0-9]{40}$ ]]
[[ ${ARTIFACT_SHA256:?} =~ ^[a-f0-9]{64}$ ]]
[[ ${DATA_VOLUME_ID:?} =~ ^vol-[a-f0-9]{8,17}$ ]]
[[ ${PUBLIC_ORIGIN:?} =~ ^https://[a-z0-9]+\.execute-api\.us-east-1\.amazonaws\.com$ ]]
[[ ${ARTIFACT_URL:?} =~ ^https://[a-z0-9][a-z0-9.-]+\.s3\.us-east-1\.amazonaws\.com/[a-zA-Z0-9._/-]+\.zip$ ]]
install -d -m 0755 /etc/drivemate-lab /usr/local/sbin
umask 077
printf '%s=%s\n' SOURCE_REVISION "$SOURCE_REVISION" ARTIFACT_SHA256 "$ARTIFACT_SHA256" ARTIFACT_URL "$ARTIFACT_URL" PUBLIC_ORIGIN "$PUBLIC_ORIGIN" DATA_VOLUME_ID "$DATA_VOLUME_ID" > /etc/drivemate-lab/bootstrap.env
cat > /usr/local/sbin/drivemate-lab-bootstrap <<'INSTALLER'
#!/bin/bash
set -Eeuo pipefail
umask 022
source /etc/drivemate-lab/bootstrap.env
export LC_ALL=C
stage=dependencies
trap 'echo "DriveMate bootstrap failed in $stage on line $LINENO" >&2' ERR
if ! command -v nginx >/dev/null || [[ ! -x /usr/bin/java ]] || ! command -v mkfs.ext4 >/dev/null || ! command -v wipefs >/dev/null || ! command -v cmp >/dev/null; then
  dnf -q -y --disablerepo='*' --enablerepo=amazonlinux install java-17-amazon-corretto-headless nginx e2fsprogs util-linux diffutils
fi
getent passwd drivemate >/dev/null || useradd --system --no-create-home --home-dir /var/lib/drivemate --shell /sbin/nologin drivemate

stage=volume
serial=${DATA_VOLUME_ID/-/}
mapfile -t matches < <(lsblk -dnro PATH,SERIAL,TYPE | awk -v serial="$serial" '$2==serial && $3=="disk" { print $1 }')
[[ ${#matches[@]} == 1 ]]
device=${matches[0]}
[[ $device =~ ^/dev/nvme[0-9]+n[0-9]+$ && -b $device ]]
[[ $(lsblk -nr -o TYPE "$device") == disk ]]
mount_dir=/var/lib/drivemate
install -d -m 0755 "$mount_dir"
mounted=$(findmnt -rn -S "$device" -o TARGET || true)
[[ -z "$mounted" || "$mounted" == "$mount_dir" ]]
if ! mountpoint -q "$mount_dir"; then
  fs=$(lsblk -dnro FSTYPE "$device")
  [[ -n "$fs" ]]
  [[ $(blkid -s TYPE -o value "$device") == ext4 && $(blkid -s LABEL -o value "$device") == DRIVEMATE_LAB ]]
  mount -o nodev,nosuid,noexec "$device" "$mount_dir"
fi
[[ $(findmnt -rn --mountpoint "$mount_dir" -o MAJ:MIN) == "$(lsblk -dnro MAJ:MIN "$device")" ]]
[[ $(blkid -s LABEL -o value "$device") == DRIVEMATE_LAB ]]
install -d -o drivemate -g drivemate -m 0700 "$mount_dir/app"

stage=release
base=/opt/drivemate-lab
release="$base/releases/$ARTIFACT_SHA256"
install -d -m 0755 "$base/releases"
if [[ ! -d "$release" ]]; then
  staging=$(mktemp -d "$base/releases/.staging-XXXXXXXX")
  trap 'rm -rf -- "$staging"' EXIT
  curl --fail --silent --show-error --proto '=https' --tlsv1.2 --connect-timeout 8 --max-time 240 --max-filesize 268435456 "$ARTIFACT_URL" -o "$staging/archive.zip"
  printf '%s  %s\n' "$ARTIFACT_SHA256" "$staging/archive.zip" | sha256sum --check --status
  python3 - "$staging" "$SOURCE_REVISION" <<'PY'
from pathlib import Path, PurePosixPath
import hashlib, json, re, sys, zipfile
destination=Path(sys.argv[1])
jar="backend-spring/target/drivemate-api-0.2.0.jar"
with zipfile.ZipFile(destination/"archive.zip") as archive:
    names=archive.namelist()
    if len(names)>4096 or len(set(names))!=len(names) or archive.getinfo("code-release.json").file_size>2*1024*1024:
        raise ValueError("invalid release entries")
    manifest=json.loads(archive.read("code-release.json"))
    if manifest.get("schema_version")!="drivemate-code-release-v1" or manifest.get("source_revision")!=sys.argv[2] or manifest.get("private_data_included") is not False:
        raise ValueError("invalid release metadata")
    selected=[n for n in names if n==jar or n.startswith("dist/")]
    if jar not in selected or "dist/index.html" not in selected or sum(archive.getinfo(n).file_size for n in selected)>256*1024*1024:
        raise ValueError("incomplete release")
    with (destination/"SHA256SUMS").open("w") as hashes:
        for n in selected:
            info=archive.getinfo(n)
            if not re.fullmatch(r"[A-Za-z0-9@_./+()-]+",n) or any(x in {".","..",""} for x in n.split("/")) or info.file_size>96*1024*1024 or (info.external_attr>>16)&0o170000==0o120000:
                raise ValueError("invalid member")
            rel="app.jar" if n==jar else n
            content=archive.read(n)
            checksum=hashlib.sha256(content).hexdigest()
            if manifest["files"].get(n)!=checksum:
                raise ValueError("release member digest mismatch")
            target=destination/rel
            target.parent.mkdir(parents=True,exist_ok=True)
            target.write_bytes(content)
            hashes.write(f"{checksum}  {rel}\n")
PY
  rm -- "$staging/archive.zip"
  chmod 0755 "$staging"
  mv -- "$staging" "$release"
  trap - EXIT
fi
(cd "$release" && sha256sum --check --status SHA256SUMS)
ln -sfnT "$release" "$base/current"
stage=service-config
public_host=${PUBLIC_ORIGIN#https://}
cat > /etc/systemd/system/drivemate-lab-api.service <<UNIT
[Unit]
Description=DriveMate lab API
RequiresMountsFor=/var/lib/drivemate
ConditionPathIsMountPoint=/var/lib/drivemate
StartLimitIntervalSec=0
[Service]
User=drivemate
Group=drivemate
WorkingDirectory=/var/lib/drivemate/app
UMask=0077
Environment=SERVER_ADDRESS=127.0.0.1
Environment=SERVER_PORT=18085
Environment=SERVER_FORWARD_HEADERS_STRATEGY=framework
Environment=DRIVEMATE_PROVIDER_MODE=disconnected
Environment=DRIVEMATE_ALLOW_LLM=false
Environment=DRIVEMATE_LOCATION_RELAY_ENABLED=false
Environment=DRIVEMATE_CORS_ORIGINS=$PUBLIC_ORIGIN
Environment="SPRING_DATASOURCE_URL=jdbc:h2:file:/var/lib/drivemate/app/drivemate;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DEFAULT_NULL_ORDERING=HIGH"
ExecStart=/usr/bin/java -Xms64m -Xmx384m -XX:ActiveProcessorCount=2 -jar /opt/drivemate-lab/current/app.jar
Restart=on-failure
RestartSec=4
TimeoutStopSec=45
SuccessExitStatus=143
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
ReadWritePaths=/var/lib/drivemate/app
IPAddressDeny=169.254.169.254/32
UNIT
cat > /etc/drivemate-lab/nginx.conf <<'NGINX'
worker_processes 1;
pid /run/drivemate-lab-web/nginx.pid;
error_log stderr crit;
events { worker_connections 256; }
http {
  include /etc/nginx/mime.types;
  default_type application/octet-stream;
  access_log off;
  server_tokens off;
  # Only successful, content-addressed assets can be reused across releases.
  map "$status:$uri" $cache_control {
    default "no-store";
    "~^(200|206|304):/_expo/static/js/web/[^/]+-[0-9a-f]{32}[.]js$" "public, max-age=31536000, immutable";
    "~^(200|206|304):/assets/.+[.][0-9a-f]{32}[.][A-Za-z0-9]+$" "public, max-age=31536000, immutable";
    "~^(200|206|304):/(?!api/)" "no-cache";
  }
  client_body_temp_path /run/drivemate-lab-web/body;
  proxy_temp_path /run/drivemate-lab-web/proxy;
  fastcgi_temp_path /run/drivemate-lab-web/fastcgi;
  uwsgi_temp_path /run/drivemate-lab-web/uwsgi;
  scgi_temp_path /run/drivemate-lab-web/scgi;
  server {
    listen 8080;
    server_name _;
    root /opt/drivemate-lab/current/dist;
    index index.html;
    client_max_body_size 6m;
    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy no-referrer always;
    add_header Cache-Control $cache_control always;
    location /api/v1/ {
      proxy_pass http://127.0.0.1:18085;
      proxy_http_version 1.1;
      proxy_set_header Host PUBLIC_GATEWAY_HOST;
      proxy_set_header X-Forwarded-Host PUBLIC_GATEWAY_HOST;
      proxy_set_header X-Forwarded-Proto https;
      proxy_set_header X-Forwarded-Port 443;
      proxy_set_header Forwarded "";
      proxy_set_header X-Forwarded-For $remote_addr;
      proxy_set_header Connection "";
      proxy_read_timeout 125s;
      proxy_buffering off;
      proxy_hide_header Cache-Control;
    }
    location ~ /\. { return 404; }
    location /_expo/ {
      try_files $uri =404;
      gzip on;
      gzip_proxied any;
      gzip_vary on;
      gzip_min_length 1024;
      gzip_comp_level 4;
      gzip_types application/javascript text/javascript;
    }
    location /assets/ { try_files $uri =404; }
    location / { try_files $uri $uri/ /index.html; }
  }
}
NGINX
sed -i "s/PUBLIC_GATEWAY_HOST/$public_host/g" /etc/drivemate-lab/nginx.conf
cat > /etc/systemd/system/drivemate-lab-web.service <<'UNIT'
[Unit]
Description=DriveMate VPC link web proxy
After=drivemate-lab-api.service
StartLimitIntervalSec=0
[Service]
Type=simple
User=nginx
Group=nginx
RuntimeDirectory=drivemate-lab-web
ExecStartPre=/usr/sbin/nginx -t -c /etc/drivemate-lab/nginx.conf
ExecStart=/usr/sbin/nginx -c /etc/drivemate-lab/nginx.conf -g "daemon off;"
Restart=on-failure
RestartSec=4
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
NoNewPrivileges=true
UNIT
systemctl daemon-reload
systemctl restart drivemate-lab-api.service drivemate-lab-web.service
stage=readiness
for attempt in $(seq 1 75); do
  if curl -sSf --max-time 3 http://127.0.0.1:8080/api/v1/health 2>/dev/null | python3 -c 'import json,sys; v=json.load(sys.stdin); sys.exit(not(v.get("status")=="ok" and v.get("provider_mode")=="disconnected"))' 2>/dev/null; then
    cmp -s "$release/dist/index.html" <(curl -fsS --max-time 4 http://127.0.0.1:8080/)
    echo "DriveMate ready: release=$SOURCE_REVISION, data volume mounted, providers disconnected."
    exit 0
  fi
  sleep 2
done
exit 1
INSTALLER
chmod 0755 /usr/local/sbin/drivemate-lab-bootstrap
cat > /etc/systemd/system/drivemate-lab-bootstrap.service <<'UNIT'
[Unit]
Description=Verify release and durable DriveMate lab volume
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=0
[Service]
Type=oneshot
StandardOutput=journal+console
StandardError=journal+console
ExecStart=/usr/local/sbin/drivemate-lab-bootstrap
RemainAfterExit=yes
Restart=on-failure
RestartSec=15
TimeoutStartSec=25min
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable drivemate-lab-bootstrap.service
systemctl start --no-block drivemate-lab-bootstrap.service
