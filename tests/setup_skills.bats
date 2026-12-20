#!/usr/bin/env bats
# 棚の skill を案件へ繋ぐ仕度（scripts/setup_skills.sh）。
#
# 主眼——**案件が己の実体を持っておれば触らぬ**。仕度が黙って壊すのが一番の事故。

load helpers

# 実体の道（dir の link を辿った物理の道）。macOS の tmp は /var → /private/var の別名の下にあるゆえ、
# 比べる両側をこれで解く。在らぬ先を指す link なら空を返し、比べは落ちる。
realp() { (cd -P "$1" 2>/dev/null && pwd -P); }

# dir の直下の名と種（d・l・f）を並べる。GNU の find -printf '%f %y' の代わり（隠れた名も含む）。
entries() {
  local e t
  for e in "$1"/* "$1"/.[!.]* "$1"/..?*; do
    [ -e "$e" ] || [ -L "$e" ] || continue
    if [ -L "$e" ]; then t=l; elif [ -d "$e" ]; then t=d; else t=f; fi
    printf '%s %s\n' "${e##*/}" "$t"
  done | sort
}

setup() {
  ROOT="$(cd "$BATS_TEST_DIRNAME/.." && pwd)"
  PROJ="$BATS_TEST_TMPDIR/proj"
  export HOME="$BATS_TEST_TMPDIR/home"
  mkdir -p "$PROJ" "$HOME"
}

@test "名を並べずに呼ぶと一覧だけ見せ、何も繋がぬ" {
  run bash "$ROOT/scripts/setup_skills.sh" --project "$PROJ"
  [ "$status" -eq 0 ]
  [[ "$output" == *"honden-coder"* ]]
  [ ! -e "$PROJ/.claude/skills" ]
}

@test "名指しで繋がる。近道（vendor）は実体へ解いて繋ぐ" {
  run bash "$ROOT/scripts/setup_skills.sh" --project "$PROJ" honden-coder skill-creator
  [ "$status" -eq 0 ]
  [ -L "$PROJ/.claude/skills/honden-coder" ]
  [ -f "$PROJ/.claude/skills/honden-coder/SKILL.md" ]
  # skill-creator は棚では近道だが、繋ぎは実体（vendor/…）を指す
  tgt=$(realp "$PROJ/.claude/skills/skill-creator")
  [[ "$tgt" == */skills/vendor/skill-creator ]]
}

@test "--all で棚の全部が繋がる" {
  run bash "$ROOT/scripts/setup_skills.sh" --project "$PROJ" --all
  [ "$status" -eq 0 ]
  [ -L "$PROJ/.claude/skills/japanese-tech-writing" ]
  [ -L "$PROJ/.claude/skills/honden-remote-ssh" ]
}

@test "**案件が己の実体を持っておれば触らぬ**" {
  mkdir -p "$PROJ/.claude/skills/honden-coder"
  echo mine > "$PROJ/.claude/skills/honden-coder/SKILL.md"
  run bash "$ROOT/scripts/setup_skills.sh" --project "$PROJ" honden-coder
  [ "$status" -eq 0 ]
  [[ "$output" == *"触らぬ"* ]]
  [ ! -L "$PROJ/.claude/skills/honden-coder" ]
  run cat "$PROJ/.claude/skills/honden-coder/SKILL.md"
  assert_output "mine"
}

@test "--unlink は link だけ外し、実体は外さぬ" {
  bash "$ROOT/scripts/setup_skills.sh" --project "$PROJ" honden-coder >/dev/null
  run bash "$ROOT/scripts/setup_skills.sh" --project "$PROJ" --unlink honden-coder
  [ "$status" -eq 0 ]
  [ ! -e "$PROJ/.claude/skills/honden-coder" ]
  mkdir -p "$PROJ/.claude/skills/mine"; echo x > "$PROJ/.claude/skills/mine/SKILL.md"
  run bash "$ROOT/scripts/setup_skills.sh" --project "$PROJ" --unlink mine
  [[ "$output" == *"棚に無い"* ]] || [[ "$output" == *"触らぬ"* ]]
  [ -e "$PROJ/.claude/skills/mine/SKILL.md" ]
}

@test "棚に無い名は飛ばして続ける" {
  run bash "$ROOT/scripts/setup_skills.sh" --project "$PROJ" no-such honden-coder
  [ "$status" -eq 0 ]
  [[ "$output" == *"棚に無い"* ]]
  [ -L "$PROJ/.claude/skills/honden-coder" ]
}

@test "**既定の繋ぎ先は honden 自身**（陣の session の cwd ゆえ）" {
  # 実 repo を汚さぬよう、棚ごと写した贋の根で確かめる
  FAKE="$BATS_TEST_TMPDIR/root"; mkdir -p "$FAKE/scripts"
  cp "$ROOT/scripts/setup_skills.sh" "$FAKE/scripts/"
  cp -R "$ROOT/skills" "$FAKE/skills"  # -R: 近道の symlink を辿らず、link のまま写す（macOS の cp -r は辿る）
  run bash "$FAKE/scripts/setup_skills.sh" honden-coder
  [ "$status" -eq 0 ]
  [ -L "$FAKE/.claude/skills/honden-coder" ]
}

@test "--codex は各人段へ skill ごとに繋ぎ、Claude 側を触らぬ" {
  FAKE="$HOME/root"
  mkdir -p "$FAKE/scripts" "$FAKE/.claude/skills"
  cp "$ROOT/scripts/setup_skills.sh" "$FAKE/scripts/"
  cp -R "$ROOT/skills" "$FAKE/skills"  # -R: 近道の symlink を辿らず、link のまま写す（macOS の cp -r は辿る）
  echo claude-owned > "$FAKE/.claude/skills/mine"
  before="$(entries "$FAKE/.claude/skills")"

  run bash "$FAKE/scripts/setup_skills.sh" --codex honden-coder skill-creator
  [ "$status" -eq 0 ]
  [ -L "$HOME/.agents/skills/honden-coder" ]
  [ -f "$HOME/.agents/skills/honden-coder/SKILL.md" ]
  [ -L "$HOME/.agents/skills/skill-creator" ]
  [[ "$(realp "$HOME/.agents/skills/skill-creator")" == */skills/vendor/skill-creator ]]
  after="$(entries "$FAKE/.claude/skills")"
  [ "$after" = "$before" ]
  run cat "$FAKE/.claude/skills/mine"
  assert_output "claude-owned"
}

@test "--codex --all は棚の直下と vendor の近道を各人段へ並べる" {
  run bash "$ROOT/scripts/setup_skills.sh" --codex --all
  [ "$status" -eq 0 ]
  [ -L "$HOME/.agents/skills/honden-coder" ]
  [ -L "$HOME/.agents/skills/find-skills" ]
  [ -L "$HOME/.agents/skills/japanese-tech-writing" ]
  [[ "$(realp "$HOME/.agents/skills/find-skills")" == */skills/vendor/find-skills ]]
}

@test "--codex は実体を上書きせず、二度目は同じ link を保つ" {
  mkdir -p "$HOME/.agents/skills/honden-coder"
  echo mine > "$HOME/.agents/skills/honden-coder/SKILL.md"
  run bash "$ROOT/scripts/setup_skills.sh" --codex honden-coder
  [ "$status" -eq 0 ]
  [[ "$output" == *"触らぬ"* ]]
  run cat "$HOME/.agents/skills/honden-coder/SKILL.md"
  assert_output "mine"

  rm -r "$HOME/.agents/skills/honden-coder"
  bash "$ROOT/scripts/setup_skills.sh" --codex honden-coder >/dev/null
  first="$(realp "$HOME/.agents/skills/honden-coder")"
  run bash "$ROOT/scripts/setup_skills.sh" --codex honden-coder
  [ "$status" -eq 0 ]
  [[ "$output" == *"繋ぎ済み"* ]]
  [ "$(realp "$HOME/.agents/skills/honden-coder")" = "$first" ]
}

@test "--codex --unlink は己の link だけ外し、旧 namespace を巻き込まぬ" {
  legacy="$BATS_TEST_TMPDIR/legacy-skills"
  mkdir -p "$legacy" "$HOME/.codex/skills"
  ln -s "$legacy" "$HOME/.codex/skills/shogun"
  bash "$ROOT/scripts/setup_skills.sh" --codex honden-coder >/dev/null

  run bash "$ROOT/scripts/setup_skills.sh" --codex --unlink honden-coder
  [ "$status" -eq 0 ]
  [ ! -e "$HOME/.agents/skills/honden-coder" ]
  [ -L "$HOME/.codex/skills/shogun" ]
  [ "$(realp "$HOME/.codex/skills/shogun")" = "$(realp "$legacy")" ]

  run bash "$ROOT/scripts/setup_skills.sh" --codex --unlink shogun
  [ "$status" -eq 0 ]
  [ -L "$HOME/.codex/skills/shogun" ]
}

@test "--codex は他所を指す link を繋ぎ直さぬ" {
  other="$HOME/other"
  mkdir -p "$other" "$HOME/.agents/skills"
  ln -s "$other" "$HOME/.agents/skills/skill-creator"

  run bash "$ROOT/scripts/setup_skills.sh" --codex skill-creator
  [ "$status" -eq 0 ]
  [[ "$output" == *"他所の link を指しておる。触らぬ"* ]]
  [ "$(realp "$HOME/.agents/skills/skill-creator")" = "$(realp "$other")" ]
}

@test "--codex --unlink は他所を指す link を外さぬ" {
  other="$HOME/other"
  mkdir -p "$other" "$HOME/.agents/skills"
  ln -s "$other" "$HOME/.agents/skills/skill-creator"

  run bash "$ROOT/scripts/setup_skills.sh" --codex --unlink skill-creator
  [ "$status" -eq 0 ]
  [[ "$output" == *"他所の link を指しておる。触らぬ"* ]]
  [ -L "$HOME/.agents/skills/skill-creator" ]
  [ "$(realp "$HOME/.agents/skills/skill-creator")" = "$(realp "$other")" ]
}

@test "繋ぎ先を作れなければ非0で止まり、成功を述べぬ" {
  : > "$HOME/.agents"

  run bash "$ROOT/scripts/setup_skills.sh" --codex honden-coder
  [ "$status" -ne 0 ]
  [[ "$output" != *"honden-coder を繋いだ"* ]]
  [[ "$output" != *"繋ぎ先:"* ]]
}

@test "書けぬ繋ぎ先では link 作成に失敗して非0で止まる" {
  mkdir -p "$HOME/.agents/skills"
  chmod 500 "$HOME/.agents/skills"

  run bash "$ROOT/scripts/setup_skills.sh" --codex honden-coder
  chmod 700 "$HOME/.agents/skills"
  [ "$status" -ne 0 ]
  [ ! -e "$HOME/.agents/skills/honden-coder" ]
  [[ "$output" != *"honden-coder を繋いだ"* ]]
}

@test "外せぬ link では非0で止まり、外したと述べぬ" {
  bash "$ROOT/scripts/setup_skills.sh" --codex honden-coder >/dev/null
  chmod 500 "$HOME/.agents/skills"

  run bash "$ROOT/scripts/setup_skills.sh" --codex --unlink honden-coder
  chmod 700 "$HOME/.agents/skills"
  [ "$status" -ne 0 ]
  [ -L "$HOME/.agents/skills/honden-coder" ]
  [[ "$output" != *"honden-coder を外した"* ]]
}

@test "繋ぎ直しの置換に失敗しても旧 link を失わぬ" {
  mkdir -p "$HOME/.agents/skills" "$HOME/bin"
  ln -s "$ROOT/skills/honden-coder" "$HOME/.agents/skills/skill-creator"
  printf '#!/usr/bin/env bash\nexit 71\n' > "$HOME/bin/mv"
  chmod +x "$HOME/bin/mv"

  run env PATH="$HOME/bin:$PATH" bash "$ROOT/scripts/setup_skills.sh" --codex skill-creator
  [ "$status" -ne 0 ]
  [[ "$output" != *"繋ぎ直した"* ]]
  [ "$(realp "$HOME/.agents/skills/skill-creator")" = "$(realp "$ROOT/skills/honden-coder")" ]
}

@test "--project と --codex の曖昧な併用は書く前に拒む" {
  run bash "$ROOT/scripts/setup_skills.sh" --project "$PROJ" --codex honden-coder
  [ "$status" -ne 0 ]
  [[ "$output" == *"併用できぬ"* ]]
  [ ! -e "$PROJ/.claude/skills/honden-coder" ]
  [ ! -e "$HOME/.agents/skills/honden-coder" ]
}

@test "symlink 越しの棚でも Codex の繋ぎ・繋ぎ直し・外しが通る" {
  ln -s "$ROOT" "$HOME/via"
  script="$HOME/via/scripts/setup_skills.sh"
  target="$HOME/.agents/skills/skill-creator"

  run bash "$script" --codex skill-creator
  [ "$status" -eq 0 ]
  [ "$(realp "$target")" = "$(realp "$ROOT/skills/skill-creator")" ]
  run bash "$script" --codex skill-creator
  [ "$status" -eq 0 ]
  [[ "$output" == *"繋ぎ済み"* ]]

  # 棚の別 skill を指す古い link を置き、実際の置換も確かめる。
  rm "$target"
  ln -s "$ROOT/skills/honden-coder" "$target"
  run bash "$script" --codex skill-creator
  [ "$status" -eq 0 ] || { echo "$output"; false; }
  [[ "$output" == *"繋ぎ直した"* ]]
  [ "$(realp "$target")" = "$(realp "$ROOT/skills/skill-creator")" ]

  run bash "$script" --codex --unlink skill-creator
  [ "$status" -eq 0 ]
  [[ "$output" == *"外した"* ]]
  [ ! -L "$target" ]
}

@test "symlink 越しの project でも同じ案件の link を繋ぎ・外せる" {
  ln -s "$ROOT" "$HOME/via"
  ln -s "$PROJ" "$HOME/project-via"
  script="$HOME/via/scripts/setup_skills.sh"
  run bash "$script" --project "$HOME/project-via" honden-coder
  [ "$status" -eq 0 ]
  [ -L "$PROJ/.claude/skills/honden-coder" ]
  run bash "$script" --project "$PROJ" honden-coder
  [ "$status" -eq 0 ]
  [[ "$output" == *"繋ぎ済み"* ]]
  run bash "$script" --project "$HOME/project-via" --unlink honden-coder
  [ "$status" -eq 0 ]
  [ ! -L "$PROJ/.claude/skills/honden-coder" ]
}

@test "symlink 越しでも棚の外を指す link は繋ぎ直さず外さぬ" {
  ln -s "$ROOT" "$HOME/via"
  other="$HOME/skills-other"
  mkdir -p "$other" "$HOME/.agents/skills"
  target="$HOME/.agents/skills/skill-creator"
  ln -s "$other" "$target"
  for flag in '' --unlink; do
    run bash "$HOME/via/scripts/setup_skills.sh" --codex ${flag:+"$flag"} skill-creator
    [ "$status" -eq 0 ]
    [[ "$output" == *"他所の link を指しておる。触らぬ"* ]]
    [ -L "$target" ]
    [ "$(readlink "$target")" = "$other" ]
  done
}

@test "mv が -T を持たぬ土地（BSD）では -fh で、dir を指す link を中へ入れずに置き換える" {
  # BSD の mv をまねる贋物: --help に --no-target-directory を出さず、-fh を受けたら
  # 「行き先が dir への link なら辿らぬ」置き換え（GNU の -Tf と同じ意味）をする
  mkdir -p "$HOME/bin" "$HOME/.agents/skills"
  real_mv="$(command -v mv)"
  cat > "$HOME/bin/mv" <<STUB
#!/usr/bin/env bash
echo "\$*" >> "$HOME/mv.calls"
case "\$1" in
  --help) echo "usage: mv [-f | -i | -n] [-hv] source target" >&2; exit 64 ;;
  -fh)
    # 実の mv で同じ意味の置き換えをする（Linux の実の mv は -T、macOS の実の mv は -h）
    if "$real_mv" --help 2>&1 | grep -q -- '--no-target-directory'; then
      exec "$real_mv" -Tf "\$2" "\$3"
    else
      exec "$real_mv" -fh "\$2" "\$3"
    fi ;;
  *) echo "mv: illegal option" >&2; exit 64 ;;
esac
STUB
  chmod +x "$HOME/bin/mv"
  ln -s "$ROOT/skills/honden-coder" "$HOME/.agents/skills/skill-creator"

  run env PATH="$HOME/bin:$PATH" bash "$ROOT/scripts/setup_skills.sh" --codex skill-creator
  [ "$status" -eq 0 ] || { echo "$output"; false; }
  [[ "$output" == *"繋ぎ直した"* ]]
  grep -q '^-fh ' "$HOME/mv.calls"
  ! grep -q -- '-T' "$HOME/mv.calls"
  # 置き換わった link は棚の skill-creator を指し、元の行き先（honden-coder）の中に link が入っておらぬ
  [ "$(realp "$HOME/.agents/skills/skill-creator")" = "$(realp "$ROOT/skills/skill-creator")" ]
  [ ! -e "$ROOT/skills/honden-coder/.skill-creator.honden.$$" ]
  run bash -c "ls -a '$ROOT/skills/honden-coder' | grep -c honden\\."
  [ "$output" = "0" ]
}
