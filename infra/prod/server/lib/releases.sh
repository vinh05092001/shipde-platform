#!/usr/bin/env bash
services=(shipde-worker shipde-api shipde-web)
release_target() {
  [[ $1 == "$BASE/releases/"* && ${1##*/} =~ ^([0-9]{8}T[0-9]{6}Z-)?[a-f0-9]{7,40}$ &&
    $(dirname "$1") == "$BASE/releases" && -d $1 && ! -L $1 ]]
}
release_link() {
  local path="$BASE/$1" target
  if [[ ! -L $path ]]; then [[ ! -e $path ]] || die "$path phải là liên kết."; return; fi
  target=$(readlink -e "$path") || die "Liên kết hỏng: $path"
  release_target "$target" || die "Đường dẫn bản phát hành không hợp lệ: $path"
  printf '%s\n' "$target"
}
link_to() {
  local name=$1 target=$2
  if [[ -z $target ]]; then rm -f "$BASE/$name"; return; fi
  ln -sfnT "$target" "$BASE/.$name.new" || return 1
  mv -Tf "$BASE/.$name.new" "$BASE/$name"
}
wait_ready() {
  local deadline=$((SECONDS + 90))
  until http_ok http://127.0.0.1:3001/health/ready && http_ok http://127.0.0.1:3000/ &&
    http_ok http://127.0.0.1:3002/health/ready; do
    ((SECONDS < deadline)) || return 1
    sleep 2
  done
}
finish_switch() {
  sync -f "$BASE" && mv -T "$BASE/.switching" "$BASE/.switch-prep" && sync -f "$BASE"
}
recover_switch() {
  [[ -d $BASE/.switching ]] || return 0
  local mode=$1 old previous
  old=$(cat "$BASE/.switching/current") && previous=$(cat "$BASE/.switching/previous") || return 1
  [[ -z $old ]] || release_target "$old" || return 1
  [[ -z $previous ]] || release_target "$previous" || return 1
  printf '%s\n' 'Đang khôi phục bản phát hành trước.'
  link_to current "$old" && link_to previous "$previous" || return 1
  if [[ $mode == live ]]; then
    if [[ -n $old ]]; then
      systemctl stop "${services[@]}" && systemctl start "${services[@]}" && wait_ready || return 1
    else
      systemctl disable --now "${services[@]}" || return 1
    fi
  fi
  [[ ! -d $BASE/.switching ]] || finish_switch
}
activate() {
  local target=$1 old previous
  release_target "$target" || die 'Bản phát hành không hợp lệ.'
  [[ ! -e $BASE/.switching ]] || die 'Cần khôi phục lần chuyển bản trước.'
  old=$(release_link current)
  previous=$(release_link previous)
  mkdir -m 0700 -p "$BASE/.switch-prep"
  printf '%s\n' "$old" >"$BASE/.switch-prep/current"
  printf '%s\n' "$previous" >"$BASE/.switch-prep/previous"
  mv -T "$BASE/.switch-prep" "$BASE/.switching"
  sync -f "$BASE"
  if link_to current "$target" && systemctl restart "${services[@]}" && wait_ready &&
    systemctl enable "${services[@]}" && link_to previous "$old"; then
    finish_switch
  else
    die 'Bản vừa chọn không đạt readiness. systemd sẽ chạy bước khôi phục.'
  fi
}
recover_pending_activation() {
  local job
  job=$(systemctl list-units --all --no-legend --plain shipde-release-{build,migrate,activate}.service)
  [[ -z $job ]] || die 'Đang build, chạy migration, chuyển bản hoặc khôi phục. Kiểm tra systemctl.'
  /bin/bash "$CONTROL/release-control.sh" live
  systemctl start shipde-release-recover.service
}
run_activation() {
  systemd-run --quiet --wait --collect --unit=shipde-release-activate -p Type=exec \
    -p RuntimeMaxSec=150s -p KillSignal=SIGKILL -p TimeoutStopSec=180s \
    -p "ExecStopPost=/bin/bash $CONTROL/release-control.sh live" \
    /bin/bash "$CONTROL/release-control.sh" activate "$1" ||
    die 'Chuyển bản thất bại. Xem sudo journalctl -u shipde-release-activate.'
}
release_env() {
  local svc=$1 workdir=$2
  shift 2
  systemd-run --quiet --wait --collect --unit="shipde-release-$svc" \
    --uid="shipde-$svc" --gid="shipde-$svc" --working-directory="$workdir" \
    -p Type=exec -p NoNewPrivileges=yes -p ProtectSystem=strict -p PrivateTmp=yes \
    -p "EnvironmentFile=$ETC/$svc.env" -p StandardOutput=null -p StandardError=null "$@"
}
prune() {
  local current previous dir name kept=0
  current=$(release_link current)
  previous=$(release_link previous)
  # Always count the two protected targets before keeping the newest remaining releases.
  [[ -z $current ]] || ((kept+=1))
  [[ -z $previous || $previous == "$current" ]] || ((kept+=1))
  while IFS= read -r name; do
    [[ $name =~ ^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{40}$ ]] || continue
    dir="$BASE/releases/$name"
    [[ $dir != "$current" && $dir != "$previous" ]] || continue
    if ((kept < 5)); then ((kept+=1)); else rm -rf --one-file-system -- "$dir"; fi
  done < <(find "$BASE/releases" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | LC_ALL=C sort -r)
}
