#!/usr/bin/env bats
# 初度の仕度のうち、**降ろす道**の試験。
#
# ここは外から来た実行可能な物を `bin/` へ置く層である。判断を一つ誤れば、
# 検めを通らぬ物が座る。出し物はまだ無いゆえ、贋の curl を立てて道を通す。
#
# 肝は**置かぬ側**である。数が違う・紙に載っておらぬ・降りてこぬ——
# どれも「一つも置かぬ」で終わらねばならぬ。半分だけ新しい `bin/` は
# どちらの版とも違う物になる。

load helpers

setup() {
  ROOT="$(cd "$(dirname "$BATS_TEST_FILENAME")/.." && pwd)"
  stub_dir
  # 本物の repo を汚さぬよう、書だけを写した仮の置き場で走らせる
  FAKE="$BATS_TEST_TMPDIR/repo"
  mkdir -p "$FAKE/scripts" "$FAKE/config" "$FAKE/bin"
  cp "$ROOT/scripts/first_setup.sh" "$FAKE/scripts/"
  cp "$ROOT/config/settings.yaml.example" "$FAKE/config/"
  export HONDEN_DB="$BATS_TEST_TMPDIR/x.db"
  # 配る物の中身と、その正しい数
  SERVE="$BATS_TEST_TMPDIR/serve"
  mkdir -p "$SERVE"
  for b in honden honden-bot honden-watch honden-parse honden-kill honden-cage; do
    printf 'これは %s の中身' "$b" > "$SERVE/$b-linux-x64"
  done
  ( cd "$SERVE" && sha256sum -- *-linux-x64 > SHA256SUMS )
  export SERVE
  stub uname 0 ""       # 下で上書きする
  fake_uname
  stub_curl_release
  stub sha256sum 0 ""   # 下で本物へ戻す
  rm -f "$STUB/sha256sum"   # 数の照らしは**本物で**行う（贋物では意味が無い）
  stub tmux 0 "tmux 3.4"
  stub flock 0 ""
  stub git 0 ""
  fake_cosign v3.1.3 0          # 既定は「v3 で、署名は我らの物」
  # **本物の導入を走らせぬ。** 試験は --yes で走るゆえ、塞がねば
  # `sudo apt-get install` が実際に動く。贋物を道の先頭に置いて止める。
  stub sudo 1 ""
  stub apt-get 1 ""
  stub brew 1 ""
  stub dnf 1 ""
  # 束も配る（署名の検めが降ろしに行く）
  printf 'にせの束' > "$SERVE/SHA256SUMS.cosign.bundle"
}


# 「入れる手」の贋物。走ると $LATE/cosign を書き、指定の版を名乗らせる。
#   fake_installer <手の名> <入れる版>
fake_installer() {
  local mgr="$1" ver="$2"
  cat > "$STUB/$mgr" <<OUTER
#!/usr/bin/env bash
printf '$mgr' >> "\$CALLS"; for a in "\$@"; do printf ' %s' "\$a" >> "\$CALLS"; done; printf '\n' >> "\$CALLS"
cat > "\$HONDEN_COSIGN" <<'INNER'
#!/usr/bin/env bash
case "\$1" in
  version) printf '{"gitVersion":"$ver"}\n'; exit 0 ;;
  verify-blob) exit 0 ;;
esac
exit 0
INNER
chmod +x "\$HONDEN_COSIGN"
exit 0
OUTER
  chmod +x "$STUB/$mgr"
}

# uname の贋物。土地を linux/x86_64 に固定する。
fake_uname() {
  {
    echo '#!/usr/bin/env bash'
    echo 'case "$1" in -s) echo Linux ;; -m) echo x86_64 ;; *) echo Linux ;; esac'
  } > "$STUB/uname"
  chmod +x "$STUB/uname"
}

# curl の贋物。出し物の応えと、配り物を返す。

run_fetch() { run bash "$FAKE/scripts/first_setup.sh" --fetch --yes; }

@test "六本とも数が合えば置く" {
  run_fetch
  assert_output --partial "六本とも数が合うた"
  assert_output --partial "v9.9.9 を置いた"
  for b in honden honden-bot honden-watch honden-parse honden-kill honden-cage; do
    [ -x "$FAKE/bin/$b" ]
    run cat "$FAKE/bin/$b"
    assert_output --partial "$b の中身"
  done
}

@test "**数が違えば一つも置かぬ**" {
  # 一本だけ中身を差し替える。紙の数は元のまま
  printf 'すり替えられた中身' > "$SERVE/honden-watch-linux-x64"
  run_fetch
  assert_failure
  assert_output --partial "検めを通らなんだ"
  assert_output --partial "一つも置いておらぬ"
  # **一本も置かれておらぬこと。** 先に降ろした三本が座ってはならぬ
  for b in honden honden-bot honden-watch honden-parse honden-kill honden-cage; do
    [ ! -e "$FAKE/bin/$b" ]
  done
}

@test "紙に載っておらぬ物は通さぬ（載せ忘れを無検査にせぬ）" {
  ( cd "$SERVE" && grep -v 'honden-parse' SHA256SUMS > t && mv t SHA256SUMS )
  run_fetch
  assert_failure
  assert_output --partial "検めを通らなんだ"
  [ ! -e "$FAKE/bin/honden" ]
}

@test "紙が空なら通さぬ（照らす物が無いのを合格にせぬ）" {
  : > "$SERVE/SHA256SUMS"
  run_fetch
  assert_failure
  [ ! -e "$FAKE/bin/honden" ]
}

@test "一本でも降りてこねば止まる" {
  rm "$SERVE/honden-bot-linux-x64"
  run_fetch
  assert_failure
  assert_output --partial "降ろせなんだ"
  [ ! -e "$FAKE/bin/honden" ]
}

# 一覧の応え（新しい順）。tag_name → draft → prerelease の並びは GitHub の応えと同じ
release_json() {   # 札 draft prerelease
  printf '{"id": 1, "tag_name": "%s", "name": "%s", "draft": %s, "prerelease": %s, "assets": [{"name": "x", "uploader": {"login": "u"}}]}' "$1" "$1" "$2" "$3"
}

@test "出し物が一つも無ければ、建てよと言う（黙って古い物を置かぬ）" {
  export API_LATEST_CODE=404 API_LIST_CODE=200 API_LIST_BODY='[]'
  run_fetch
  assert_failure
  assert_output --partial "出し物が無い"
  refute_output --partial "断られた"
  [ ! -e "$FAKE/bin/honden" ]
}

@test "**出し物が全て prerelease なら、一覧から最新を採って降ろす**（課題 #91）" {
  export API_LATEST_CODE=404 API_LIST_CODE=200
  export API_LIST_BODY="[$(release_json v9.9.9-rc.5 false true), $(release_json v9.9.9-rc.4 false true)]"
  run_fetch
  assert_success
  assert_output --partial "仮の版（prerelease）を降ろす: v9.9.9-rc.5"
  assert_output --partial "降ろす版: v9.9.9-rc.5"
  assert_output --partial "署名は我らの物である"
  assert_output --partial "六本とも数が合うた"
  [ -x "$FAKE/bin/honden" ]
}

@test "一覧では draft を飛ばし、その次の物を採る" {
  export API_LATEST_CODE=404 API_LIST_CODE=200
  export API_LIST_BODY="[$(release_json v9.9.9-rc.6 true true), $(release_json v9.9.9-rc.5 false true)]"
  run_fetch
  assert_success
  assert_output --partial "降ろす版: v9.9.9-rc.5"
  refute_output --partial "v9.9.9-rc.6"
}

@test "一覧が draft だけなら、出し物が無いと言う" {
  export API_LATEST_CODE=404 API_LIST_CODE=200
  export API_LIST_BODY="[$(release_json v9.9.9-rc.6 true true)]"
  run_fetch
  assert_failure
  assert_output --partial "出し物が無い"
  [ ! -e "$FAKE/bin/honden" ]
}

@test "正式版が在れば latest をそのまま使い、一覧は引かぬ・仮の版の知らせも出さぬ" {
  run_fetch
  assert_success
  assert_output --partial "降ろす版: v9.9.9"
  refute_output --partial "仮の版"
  run bash -c "grep -c 'per_page' '$CALLS' || true"
  assert_output "0"
}

@test "**403 は「無い」と言わず、断られたと言う**（回数の制限）" {
  export API_LATEST_CODE=403 API_LATEST_BODY='{"message": "API rate limit exceeded"}'
  run_fetch
  assert_failure
  assert_output --partial "断られた"
  assert_output --partial "回数の制限"
  refute_output --partial "出し物が無い"
  [ ! -e "$FAKE/bin/honden" ]
}

@test "429 も断られたと言う・一覧が 403 の時も同じ" {
  export API_LATEST_CODE=429
  run_fetch
  assert_failure
  assert_output --partial "断られた"
  export API_LATEST_CODE=404 API_LIST_CODE=403
  run_fetch
  assert_failure
  assert_output --partial "断られた"
  refute_output --partial "出し物が無い"
}

@test "通信が倒れた時は、届かなんだと言う（無いとは言わぬ）" {
  export API_CURL_FAIL=1
  run_fetch
  assert_failure
  assert_output --partial "届かなんだ"
  refute_output --partial "出し物が無い"
}

@test "仮の版でも署名が認められねば一つも置かぬ（検めは弱めぬ）" {
  export API_LATEST_CODE=404 API_LIST_CODE=200
  export API_LIST_BODY="[$(release_json v9.9.9-rc.5 false true)]"
  fake_cosign v3.1.3 1
  run_fetch
  assert_failure
  assert_output --partial "署名が我らの物と認められなんだ"
  [ ! -e "$FAKE/bin/honden" ]
}

@test "配っておらぬ土地では降ろさぬ" {
  {
    echo '#!/usr/bin/env bash'
    echo 'case "$1" in -s) echo Linux ;; -m) echo riscv64 ;; esac'
  } > "$STUB/uname"
  chmod +x "$STUB/uname"
  run_fetch
  assert_failure
  assert_output --partial "配っておらぬ"
}

@test "取りに行く先は repo の下だけ" {
  run_fetch
  run bash -c "grep '^curl' '$CALLS' | grep -v 'github.com/sousuke0422/honden\|api.github.com/repos/sousuke0422/honden' | grep -c http || true"
  assert_output "0"
}

@test "設定が無ければ雛形から作り、あるものは触らぬ" {
  run_fetch
  [ -f "$FAKE/config/settings.yaml" ]
  echo "# 手で直した" >> "$FAKE/config/settings.yaml"
  run bash "$FAKE/scripts/first_setup.sh" --fetch --yes
  run cat "$FAKE/config/settings.yaml"
  assert_output --partial "手で直した"
}

# ── 署名 ────────────────────────────────────────────────────────────

@test "署名が通れば、そう言うて置く" {
  run_fetch
  assert_output --partial "署名は我らの物である"
  [ -x "$FAKE/bin/honden" ]
}

@test "**縛りを渡しておるか**（身元と発行者の両方）" {
  run_fetch
  run bash -c "grep '^cosign' '$CALLS'"
  assert_output --partial "verify-blob"
  assert_output --partial "--certificate-identity-regexp"
  assert_output --partial "workflows/release\\.yml@refs/tags/"
  assert_output --partial "--certificate-oidc-issuer"
  assert_output --partial "token.actions.githubusercontent.com"
}

@test "**署名が通らねば一つも置かぬ**" {
  fake_cosign v3.1.3 1
  run_fetch
  assert_failure
  assert_output --partial "署名が我らの物と認められなんだ"
  for b in honden honden-bot honden-watch honden-parse honden-kill honden-cage; do
    [ ! -e "$FAKE/bin/$b" ]
  done
}

@test "cosign が無ければ、まず入れてよいか訊く" {
  # 贋の apt が「入った」ことにする
  {
    echo '#!/usr/bin/env bash'
    echo 'printf "apt-get" >> "$CALLS"; for a in "$@"; do printf " %s" "$a" >> "$CALLS"; done; printf "\n" >> "$CALLS"'
    echo 'exit 0'
  } > "$STUB/apt-get"
  chmod +x "$STUB/apt-get"
  stub sudo 0 ""
  run_fetch     # 本物の cosign が道に在るので「入った」ことになる
  assert_success
  assert_output --partial "署名は我らの物である"
}

@test "cosign が無く、入れられもせねば断る（「あれば検める」にせぬ）" {
  # 手元に本物の cosign が在ることがある。**消すのではなく、指す先を変える**
  HONDEN_COSIGN=/nonexistent/cosign run_fetch
  assert_failure
  assert_output --partial "検められぬ物は置かぬ"
  assert_output --partial "insecure-skip-signature"
  [ ! -e "$FAKE/bin/honden" ]
}

@test "**建てる道は、飛ばす旗より先に来る**（急ぐ者を危うい道へ導かぬ）" {
  HONDEN_COSIGN=/nonexistent/cosign run_fetch
  assert_failure
  printf '%s\n' "$output" > "$BATS_TEST_TMPDIR/out.txt"
  a=$(grep -n -- '--build' "$BATS_TEST_TMPDIR/out.txt" | head -1 | cut -d: -f1)
  b=$(grep -n -- 'insecure-skip-signature' "$BATS_TEST_TMPDIR/out.txt" | head -1 | cut -d: -f1)
  [ -n "$a" ]
  [ -n "$b" ]
  [ "$a" -lt "$b" ]
}

@test "**cosign は brew を先に試す**（土地の archive は古いことがある）" {
  # 両方あるとき、どちらへ行くか。cosign は上流に近いほうを採る
  stub apt-get 0 ""
  stub brew 0 ""
  stub sudo 0 ""
  HONDEN_COSIGN=/nonexistent/cosign run_fetch || true
  # 先に呼ばれたほうが上に来る
  run bash -c "grep -n -e '^brew' -e '^apt-get' '$CALLS' | head -1"
  assert_output --partial "brew"
}

@test "土台の道具は土地の手を先に試す（brew に寄せぬ）" {
  # 土台の道具は本物が在るゆえ、その枝は踏めぬ。**順そのものを問う。**
  # brew は /home/linuxbrew に入り土地の物を覆い隠すゆえ、tmux や git まで
  # 寄せるのは筋が違う——cosign だけが例外である。
  run bash "$FAKE/scripts/first_setup.sh" --pkg-order
  assert_success
  assert_line --index 0 --partial "既定:   apt brew dnf"
  assert_line --index 1 --partial "cosign: brew apt dnf"
}

@test "**入れた物が古ければ、次の手へ回る**（同じ apt でも中身が違う）" {
  # 素の Ubuntu の apt は cosign 2.6.2、WakeMeOps（第三者 repo）を足しておれば
  # 3.1.3。**外からは見分けられぬ**ゆえ、順で当てるのではなく入れてから検める。
  # ここでは先に試す手（brew）が古い物を、次の手（apt）が使える物を入れる。
  LATE="$BATS_TEST_TMPDIR/late"
  mkdir -p "$LATE"
  export HONDEN_COSIGN="$LATE/cosign"     # 初めは無い
  fake_installer brew    v2.6.2
  fake_installer apt-get v3.1.3
  rm -f "$STUB/dnf"                       # 三つ目の手は無いことにする
  stub_sudo_exec                            # 特権昇格は後ろの命へ道を譲る

  run_fetch
  assert_success
  assert_output --partial "brew の cosign は用を成さぬ"
  assert_output --partial "cosign を apt で入れた"
  assert_output --partial "署名は我らの物である"
}

@test "**v2 の cosign では断る**（素の apt が配るのはこちらのことがある）" {
  fake_cosign v2.6.2 0
  run_fetch
  assert_failure
  assert_output --partial "cosign が古い"
  assert_output --partial "2.6.2"
  [ ! -e "$FAKE/bin/honden" ]
}

@test "**版が読めぬ時も断る**（読めぬ物を新しいと見なさぬ）" {
  fake_cosign "こわれた" 0
  run_fetch
  assert_failure
  assert_output --partial "版が読めぬ"
  [ ! -e "$FAKE/bin/honden" ]
}

@test "束が降りてこねば止まる（無い署名を通さぬ）" {
  rm "$SERVE/SHA256SUMS.cosign.bundle"
  run_fetch
  assert_failure
  assert_output --partial "署名の束を降ろせなんだ"
  [ ! -e "$FAKE/bin/honden" ]
}

@test "旗を明示すれば飛ばすが、必ず警める" {
  export HONDEN_COSIGN=/nonexistent/cosign
  run bash "$FAKE/scripts/first_setup.sh" --fetch --yes --insecure-skip-signature
  assert_output --partial "署名を検めずに降ろす"
  assert_output --partial "**署名は検めておらぬ**"
  [ -x "$FAKE/bin/honden" ]
}

@test "旗を飛ばしても、数の検めは残る（守りを二つとも外さぬ）" {
  export HONDEN_COSIGN=/nonexistent/cosign
  printf 'すり替えられた中身' > "$SERVE/honden-watch-linux-x64"
  run bash "$FAKE/scripts/first_setup.sh" --fetch --yes --insecure-skip-signature
  assert_failure
  assert_output --partial "検めを通らなんだ"
  [ ! -e "$FAKE/bin/honden" ]
}

# ── 一覧の読み方（jq・python3・どちらも無い時の awk）。**三つの道が同じ答えを出す** ──
#
# 道具を隠すため、/usr/bin と /bin の物を写しの道へ並べ、隠す物だけを抜く。
# 道が違っても決まりは同じ: tag_name が空でない文字列で、draft が true でない最初の物。
lean_path() {   # 隠す道具の名… → 抜いた道の dir を出す
  local d="$BATS_FILE_TMPDIR/lean-$(printf '%s-' "$@")" f n hide
  if [ ! -d "$d" ]; then
    # 並べて回されても半端な物を見せぬよう、別名で作り終えてから名を替える
    local tmp="$d.$$"
    mkdir -p "$tmp"
    for f in /usr/bin/* /bin/*; do
      n=${f##*/}; hide=0
      case " $* " in *" jq "*) [ "$n" = jq ] && hide=1 ;; esac
      case " $* " in *" python3 "*) case "$n" in python3*) hide=1 ;; esac ;; esac
      case " $* " in *" $n "*) hide=1 ;; esac
      [ "$hide" = 1 ] && continue
      [ -e "$tmp/$n" ] || ln -s "$f" "$tmp/$n"
    done
    mv "$tmp" "$d" 2>/dev/null || rm -r "$tmp"
  fi
  printf '%s' "$d"
}

# 三つの道（jq／python3／awk）で同じ一覧を走らせ、道ごとに $1（検めの関数）を当てる
run_fetch_three_ways() {
  local check="$1" way
  for way in jq python3 awk; do
    rm -f "$FAKE/bin/honden" "$FAKE/bin/honden-bot" "$FAKE/bin/honden-watch" "$FAKE/bin/honden-parse" "$FAKE/bin/honden-kill" "$FAKE/bin/honden-cage"
    case "$way" in
      jq)      LEAN=$(lean_path python3) ;;
      python3) LEAN=$(lean_path jq) ;;
      awk)     LEAN=$(lean_path jq python3) ;;
    esac
    run env PATH="$STUB:$LEAN" bash "$FAKE/scripts/first_setup.sh" --fetch --yes
    "$check" || { echo "道: $way"; echo "$output"; return 1; }
  done
}

picks_ok_rc5() { [ "$status" -eq 0 ] && [[ "$output" == *"降ろす版: v9.9.9-rc.5"* ]] && [[ "$output" != *"v9.9.9-rc.6"* ]]; }
refuses_none() { [ "$status" -ne 0 ] && [[ "$output" == *"出し物が無い"* ]] && [[ "$output" != *"降ろす版"* ]] && [[ "$output" != *"v9.9.9-rc.6"* ]]; }

@test "**キーの並びが違う一覧でも draft の札を採らぬ**（三つの道）" {
  export API_LATEST_CODE=404 API_LIST_CODE=200
  # draft → prerelease → tag_name の並び。一つ目は draft
  export API_LIST_BODY='[{"draft": true, "prerelease": true, "tag_name": "v9.9.9-rc.6"}, {"draft": false, "prerelease": true, "tag_name": "v9.9.9-rc.5"}]'
  run_fetch_three_ways picks_ok_rc5
}

@test "**draft の後に tag_name が null の項目が続いても、draft の札を採らぬ**（三つの道）" {
  export API_LATEST_CODE=404 API_LIST_CODE=200
  export API_LIST_BODY='[{"tag_name": "v9.9.9-rc.6", "draft": true, "prerelease": true}, {"tag_name": null, "draft": false, "prerelease": false}]'
  run_fetch_three_ways refuses_none
}

@test "**draft だけの一覧は、三つの道とも出し物が無いと言う**" {
  export API_LATEST_CODE=404 API_LIST_CODE=200
  export API_LIST_BODY="[$(release_json v9.9.9-rc.6 true true), $(release_json v9.9.9-rc.7 true false)]"
  run_fetch_three_ways refuses_none
}

@test "三つの道とも、draft を飛ばして次の物を、入れ子の中の名に惑わされず採る" {
  export API_LATEST_CODE=404 API_LIST_CODE=200
  export API_LIST_BODY='[{"tag_name": "v9.9.9-rc.6", "draft": true, "prerelease": true, "body": "\"tag_name\": \"v0.0.1\""}, {"assets": [{"name": "x", "tag_name": "v0.0.2"}], "tag_name": "v9.9.9-rc.5", "prerelease": true, "draft": false}]'
  run_fetch_three_ways picks_ok_rc5
}

# ── 読めなかったのと、読めて無かったのは別の話（三つの道が同じ答え） ──

reads_failed() {
  [ "$status" -ne 0 ] && [[ "$output" == *"一覧を読めなんだ"* ]] && [[ "$output" != *"出し物が無い"* ]] \
    && [[ "$output" != *"降ろす版"* ]] && [ ! -e "$FAKE/bin/honden" ]
}

@test "**壊れた一覧は、三つの道とも「読めなんだ」で止まる**（「出し物が無い」と言わぬ）" {
  export API_LATEST_CODE=404 API_LIST_CODE=200
  local body
  for body in \
    '[{"tag_name": "v9.9.9-rc.5", "draft": false, "prerelease": tr' \
    '<html><body>rate limited</body></html>' \
    '{"message": "not a list"}' \
    '[{"tag_name": "v9.9.9-rc.5", "draft": false}] 余り' \
    '[{"tag_name": "v9.9.9-rc.5", "draft": false}}' \
    '[{"tag_name": "v9.9.9-rc.5", "draft": false, "body": "閉じぬ文字列}]' \
    ''; do
    export API_LIST_BODY="$body"
    run_fetch_three_ways reads_failed || { echo "一覧: $body"; return 1; }
  done
}

@test "読めて空の一覧は、読めなんだではなく「出し物が無い」" {
  export API_LATEST_CODE=404 API_LIST_CODE=200 API_LIST_BODY='[]'
  run_fetch_three_ways refuses_none
}

@test "**python3 の道は、端末の文字コードに左右されず日本語の本文を読む**（LC_ALL=C・euc_jp）" {
  export API_LATEST_CODE=404 API_LIST_CODE=200
  export API_LIST_BODY='[{"tag_name": "v9.9.9-rc.6", "draft": true, "prerelease": true, "body": "日本語の本文：下書き"}, {"tag_name": "v9.9.9-rc.5", "draft": false, "prerelease": true, "body": "日本語の本文：試し版。署名の検めは変わらぬ"}]'
  local enc
  for enc in "LC_ALL=C" "PYTHONIOENCODING=euc_jp" "LC_ALL=C PYTHONIOENCODING=euc_jp"; do
    rm -f "$FAKE/bin/honden" "$FAKE/bin/honden-bot" "$FAKE/bin/honden-watch" "$FAKE/bin/honden-parse" "$FAKE/bin/honden-kill" "$FAKE/bin/honden-cage"
    # shellcheck disable=SC2086
    run env PATH="$STUB:$(lean_path jq)" $enc bash "$FAKE/scripts/first_setup.sh" --fetch --yes
    picks_ok_rc5 || { echo "環境: $enc"; echo "$output"; return 1; }
  done
}

@test "flock(1) が道に無くても、道具の確かめは足りぬと言わず通る（macOS には util-linux の flock が無い）" {
  rm -f "$STUB/flock"
  LEAN=$(lean_path flock)
  ! PATH="$STUB:$LEAN" command -v flock
  run env PATH="$STUB:$LEAN" bash "$FAKE/scripts/first_setup.sh" --fetch --yes
  assert_success
  refute_output --partial "flock が無い"
  refute_output --partial "件足りぬ"
  assert_output --partial "六本とも数が合うた"
}
