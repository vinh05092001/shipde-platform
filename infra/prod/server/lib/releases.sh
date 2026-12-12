#!/usr/bin/env bash
services=(shipde-worker shipde-api shipde-web)
release_link() {
  local path="$BASE/$1" target
  if [[ ! -L $path ]]; then [[ ! -e $path ]] || die "$path phải là liên kết."; return; fi
  target=$(readlink -e "$path") || die "Liên kết hỏng: $path"
  [[ $target == "$BASE/releases/"* && ${target##*/} =~ ^([0-9]{8}T[0-9]{6}Z-)?[a-f0-9]{7,40}$ &&
    $(dirname "$target") == "$BASE/releases" ]] || die "Đường dẫn bản phát hành không hợp lệ: $path"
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
recover_switch() {
  [[ -d $BASE/.switching ]] || return 0
  local old previous
  old=$(cat "$BASE/.switching/current")
  previous=$(cat "$BASE/.switching/previous")
  printf '%s\n' 'Đang khôi phục bản phát hành trước.'
  link_to current "$old" && link_to previous "$previous" || return 1
  if [[ -n $old ]]; then
    systemctl restart "${services[@]}" && wait_ready || return 1
  else
    systemctl disable --now "${services[@]}" || return 1
  fi
  rm -r -- "$BASE/.switching"
}
activate() {
  local target=$1 old previous
  old=$(release_link current)
  previous=$(release_link previous)
  mkdir -p "$BASE/.switch-prep"
  printf '%s\n' "$old" >"$BASE/.switch-prep/current"
  printf '%s\n' "$previous" >"$BASE/.switch-prep/previous"
  mv -T "$BASE/.switch-prep" "$BASE/.switching"
  if link_to current "$target" && systemctl restart "${services[@]}" && wait_ready &&
    systemctl enable "${services[@]}" && link_to previous "$old"; then
    rm -r -- "$BASE/.switching"
  else
    recover_switch || die 'Khôi phục chưa đạt readiness. Giữ máy ở chế độ bảo trì và kiểm tra journal.'
    die 'Bản vừa chọn không đạt readiness. Đã khôi phục trạng thái trước.'
  fi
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
