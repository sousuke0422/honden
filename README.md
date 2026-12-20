# honden

多エージェント運用の差配層。

`multi-agent-shogun` の流れを汲む。跡目を継いだのではなく、
あちらの考え方と作法を受けて別に起こした。
軍勢はそのまま残し、配管だけを書き換える。

tmux の上に CLI エージェントを何体も並べ、SQLite の正本ひとつを介して働かせる。
受け渡し、キュー、見張り、門は、bash と YAML ではなく型と試験のある層に置いた。

---

## 始め方

### 要るもの

| | | |
|---|---|---|
| tmux | 3.0 以上 | 陣を組む |
| [Bun](https://bun.sh) | 1.2 以上 | CLI を建てる |
| Rust | 1.75 以上 | 芯（見張り）を建てる |
| `flock` `curl` `ps` | util-linux 等 | 生死の確かめと配り |

Bun と Rust は建てるときだけ要る。
出し物から降ろすなら `curl` で足りる。

エージェントの CLI（Claude Code、Codex、Cursor、OpenCode など）は別途入れておく。
honden はそれらを起こす側で、中身は問わない。

### 仕度

```bash
git clone --recurse-submodules https://github.com/sousuke0422/honden
cd honden
bash scripts/first_setup.sh
bash scripts/setup_githooks.sh   # Cursor が差す Co-authored-by を落とす（任意・この worktree だけ）
```

`setup_githooks.sh` は `core.hooksPath` を**走らせた worktree にだけ**据える
（`extensions.worktreeConfig` を立て、`git config --worktree` で書く）。
指す先は、どの木で走らせても**本の木（primary worktree）の `.githooks` の絶対路**である。
`git worktree add` は作った側の `config.worktree` を新しい木へ写すので、相対の路では、
`.githooks` の無い枝の木で hook が警め無しに外れる。本の木に `.githooks` が無ければ、script は何も書かずに止まる。

据えた後、**どの木でも指しておる路が実在する**ことを確かめる。見るのは出所ではなく、
**指す先に `commit-msg` と `prepare-commit-msg` が実在し、実行できること**である（出所の表示だけでは、指す先が消えておっても気づけぬ）。
`setup_githooks.sh` は、入口二本が実行できなければ何も据えずに止まり（git は実行権の無い hook を黙って走らせぬ）、
据えた後は自らこれを検め、NG があれば非ゼロで終える。いつでも打てる:

```bash
bash scripts/check_githooks.sh      # 木ごとに ok / NG。NG が一つでもあれば非ゼロ
```

指す先は本の木の `.githooks` ゆえ、**本の木が `.githooks` を持たぬ枝へ移る・repo の在処を動かす・
本の木を動かすか消す**と、git は警めを出さずに、どの木でも hook が落ちる。NG はその印である
（本の木を `.githooks` の在る枝へ戻すか、repo を元の在処へ戻すか、`setup_githooks.sh` を据え直す）。
据えておらぬ木（global の hook が走る）は `--` と出て、NG には数えぬ（`--all` で数える）。

共有の `.git/config` に `core.hooksPath` が在れば全 worktree に効いておる——
`setup_githooks.sh` が示した外し方（`git config --local --unset core.hooksPath`）を見よ。
`extensions.worktreeConfig` は古い git が拒むことがある（理由と版は script の冒頭の註）。

道具を確かめ、本体を用意し、設定と正本を整えて一覧で結ぶ。
**勝手には入れない。**
何かを入れる前に必ず訊く（`--yes` で省ける）。

本体の手に入れ方は二つある。

| | | |
|---|---|---|
| `--fetch` | 出し物から降ろす | `curl` と `cosign`（署名を検めるため） |
| `--build` | 手元で建てる | Bun と Rust。何も降ろさないので cosign は要らない |

### 建てる（手を入れるなら）

```bash
bun install
bun run build:all                   # bin/ に 5 つ揃う
```

`build` だけなら CLI（`honden` と `honden-bot`）、`build:core` なら Rust の三つ（芯 `honden-watch`、門の解析器 `honden-parse`、始末の `honden-kill`）である。
cargo の産物は `bin/` へ移す。
出陣も門も `bin/` しか見ないからである。

上書きではなく置き換える。
陣が立っている間、芯は自分の binary を掴んでいるので `cp` は `Text file busy` で倒れる。
`mv` なら名札を差し替えるだけなので、走っている側は古い実体を持ったまま生き続け、次に立つときから新しくなる。

芯は依存ゼロで 350 KiB、解析器は 520 KiB。
CLI は Bun ごと抱えるので 95 MiB になる。

`honden-kill` だけは `libc` を借りている。
芯の依存ゼロは**常駐する側**の掟で、数ミリ秒で終わるこれには理由が及ばない。
`kill(2)` を手で宣すると、土地で幅の変わる型を数で書くことになる（arm64 で一度それをやった）。

### 顔ぶれを入れる

`first_setup.sh` がここまでやる。
手で入れ替えるときは次のとおり。

**名簿が空のままでは何も送れない。**
誰が何の CLI でどのモデルを使うかを `config/settings.yaml` に書き、正本へ写す。
雛形は `config/settings.yaml.example` にある。

```bash
bin/honden roster sync --settings config/settings.yaml
bin/honden roster                                       # 入ったか確かめる
```

### 顔ぶれを差し替える

役ごとの CLI と模型、足軽の頭数は `honden roster set` で変えられる。
端末なら一人ずつ訊き、空で送れば据え置きになる。
`settings.yaml` の注釈は残る。

```
bash configure-agents.sh                 訊く
bash configure-agents.sh --dry-run       下見（書かぬ）
honden roster set --karo claude:claude-sonnet-5 --yes
```

macOS は `configure-agents.command` を、Windows は `configure-agents.bat` を二度打ちすれば同じ物が WSL で起きる。

CLI を変えるなら模型も対で求められる。
模型だけ残すと黙って動かない（Cursor に Claude の模型を指したまま沈黙した実例がある）。
立っている陣には効かず、次の出陣から反映される。

### 出陣

```bash
bash shutsujin_departure.sh              # 陣を組み、CLI を起こし、芯と窓と耳を立てる
bash shutsujin_departure.sh status       # 陣、芯、窓、門の生死
tmux attach -t honden                    # 本陣（人が座る）
bash shutsujin_departure.sh down         # 撤収
```

窓は `http://127.0.0.1:8788` にある。

撤収は自分が立てた陣だけを畳む。
立てたときに付けた印（`@honden`）がこの置き場を指す陣に限り、名が同じでも印の無い陣やよその陣には手を出さない。
生の `tmux kill-session` を打つ道は D006 が閉じたままで、畳む筋はこの一つに寄せてある。

---

## 何ができるか

| | 命令 | |
|---|---|---|
| 司令を出す | `honden cmd new` | 受け入れ条件つき。全条件が証拠で覆われるまで閉じられない |
| 任を振る | `honden task assign` | 持ち場が重なれば振れない（`claim`） |
| 報せる | `honden report submit` → `report qc` | 足軽から軍師、家老へと自ずと流れる |
| 裁定を仰ぐ | `honden decision raise` / `decide` | 殿の裁可待ちは戦況の頭に出る |
| 戦況を見る | `honden dashboard [--serve]` | 生成物は作らない。読む時に組む |
| 様子を見る | `honden status` | 「不在」と「待機」を言い分ける |
| 起こす | `honden nudge` | 芯が正本の動きを拾って自ずと叩く |
| 報せを撃つ | `honden notify` | 卓上の通知と ntfy。二度は撃たない |
| 携帯から受ける | `honden ntfy listen` | 殿が床から命じられる |
| 殿の task | `honden say` | 陣の司令とは別物。連続日数を数える |
| 門 | `honden guard check` | 危うい命を止め、直訴と手形で通す |
| 引く | `honden search` / `honden log` | 台帳と取り込んだ物を辿る |
| 切り戻す | `honden export --out` | 正本を旧環境の YAML へ吐く |

`honden help` で全部、`honden help <名>` で一つ出る。

---

## 通信の形

エージェント同士は直接つながらない。
やり取りは正本を経由し、変化を芯が拾って tmux 越しに起こす。
**通信路は正本ひとつだけになる。**

```bash
honden inbox write karo "cmd_048 を書いた。実行せよ。" cmd_new shogun
honden inbox read                     # 自分宛の未読
honden inbox ack <id>...             # read が見せた分を既読に（処理の前に）
```

起こす合図は短い。
`inbox3`（未読 3 件）だけを送り、本文は tmux を通らない。
エージェントが自分で正本を読む。

これは決めであり、門でも支えている。
他人のペインへ手を入れる tmux の副命令（`send-keys`、`respawn-pane`、`paste-buffer`、`run-shell` など）は D014 で塞いである。
読む側（`capture-pane` と `list-panes`）は塞がない。

---

## 門（guard）

危うい命を止める層である。
二段で見る。

1. **紋様**：D001 から D016。再帰的な削除、`git push --force`、`sudo`、`.gitignore` を迂回する `git add -f`、秘密鍵の読み出しなど。**文字列をそのまま見るだけ**で、取りこぼしはあっても取り過ぎはしない
2. **構文**：Rust の解析器（brush-parser）で命を単位へ割り、**後で実行される命を取り出す**。`if`、`for`、`$()`、改行、`{ }` で紋様を跨がせない

二段目が本務である。
問いは「これは危ない形か」ではなく、**「この語は、後で命として実行されるか」**である。

```
sh -c 'rm -rf /'              引用の中は文字ではなく命
find /tmp -exec rm -rf / \;   -exec の後ろは命
env -i rm -rf /               包み。中の命が本体
chroot / rm -rf /             同上
```

包みは名の一覧ではなく**旗の仕様**で読む。
文字列で渡された命は解き直して再帰する。
**解けなければ通さない** —— 命の名が `$SHELL` のように展開に依るとき、深すぎるとき、多すぎるときは拒む（fail-closed）。

> 誤検知は「実物 14,131 通りで零」と測ったことがあるが、**それは誤検知の軸だけを測ったもので、回避の軸は測っていなかった**。
> 実際、その後の監査で `env rm -rf /` と `sh -c 'rm -rf /'` が素通りしていた。
> いまは通らぬはずの形を意図して作って撃つ釘を持っている。

### 守るもの、守らないもの

**守るのは事故であって、悪意ではない。**

三度の監査で、次がすべて素通りすることを実測した。

```
python3 -c "import os; os.system('…')"   別の言語の中は読めない
node -e "…"  /  perl -e "…"  /  awk 'BEGIN{system("…")}'
vim -c '!…' -c q                         編集器の中から起こす
echo '…' | sh                            文字列が管を通って shell へ入る
base64 で包んだもの                      走らせるまで中身が定まらない
```

最後の二つは**列挙では原理的に届かない**。
ほかも、言語処理系をひとつ封じれば次が残る。

だから**これは堀であって城壁ではない**。
本当に隔てたければ LXC か systemd container を使う（#12 で追う）。

打ち間違いや反射で打つ危険な命は止まる。
隠そうとする者は止まらない。
**その線を書いておくことが、この層にできる一番のことである。**

止められた側は直訴できる。

```bash
honden guard appeal --cmd "…" --reason "…"     # 配下が申し出る
honden guard grant --agent ashigaru3 --cmd …   # 将軍が一度きりの手形を切る
honden guard charter --agent … --repo … --uses 5 --ttl-min 60   # 許状（複数回）
honden guard denials                            # 同じ紋様が叩かれ続けていないか
```

`D001`、`D006`、`D007`、`D008` は手形でも通らない。
ここだけは絶対域とした。

### 己の下だけを始末する

D006 は生の `kill`、`pkill`、`killall`、`tmux kill-*` を拒む。
だが滞った process を止める道が一つも無いと、詰まったときに人を呼ぶしかない。

そこで**ただ一つの道**を開けてある。

```bash
honden-kill <pid> [--signal TERM|INT|HUP]
```

- **己の pane の系譜の下にある pid だけ**を撃つ。外なら拒み、跡を残す
- 検めと送信を**一息で**行う。間に pid が別の process へ移る隙を残さない
- **群れを撃つ形は受けない**。負の pid は process group、`0` は自分の group、`-1` は撃てるすべてである
- `SIGKILL` は入れていない。後始末をさせずに落とすと、掴んでいた錠やファイルが残る

`TMUX_PANE` は環境変数なので騙れる。
だから名乗りをそのまま信じず、**自分の系譜がその pane の下にあるか**を先に照らす。

**門は pid を見ない。**
系譜を辿るのは「いま」を見る仕事で、紋様の層は静のまま置きたい。
門に動を持たせると、門の側に検めと実行の隙が生まれる。

### 判じの群れ（golden）

門の直しや解き手の上げは、どこかの命の判じを黙って替えうる。
そこで、命の群れを撃って前の判じと比べる。

群れは `test/fixtures/guard-corpus.jsonl` に一行一件で置いてある。
各件は、攻撃の形（`attack`）か無害な形（`benign`）かの印と、記録した判じ（`allow` か `deny:<札>`）を持つ。
`bun test` の中で撃ち、記録と食い違えば落ちる。
落ちるときは、止める側に変わった件と通す側に変わった件を分けて挙げる。

```bash
bun run test:guard-corpus              # 群れを撃って記録と比べる
bun run test:guard-corpus --update     # 正しい変化なら、記録を今の判じで書き換える
```

攻撃の形が通す側に変わったときは、`--update` でも書き換えない。
門を緩める変更は、群れの件を手で書き換えて、差分で人に見せる。

手元の群れ（実際に打った命の履歴など）は repo に入れない。
在処を環境変数で渡すと、同じ仕組みで撃てる。

```bash
HONDEN_GUARD_CORPUS=~/guard-history.json bun run test:guard-corpus --update   # 記録を作る
HONDEN_GUARD_CORPUS=~/guard-history.json bun run test:guard-corpus            # 比べる
```

群れは命の字の JSON 配列か、上と同じ一行一件の形で置く。
記録は既定で `<群れ>.golden.jsonl` に書く（`HONDEN_GUARD_CORPUS_GOLDEN` で替えられる）。
これも repo の外に置くこと。
環境変数が無ければ手元の群れは撃たないので、CI では落ちない。

**食い違いは命の全文を出す。**
手元の群れの命には、秘密や手元の道や人の名が混じりうる。
出力を貼る先に気をつけること。

---

## 携帯から（ntfy）

殿と陣の双方向である。
SSH も VPN も要らない。

| 向き | |
|---|---|
| 陣から携帯 | 裁可待ち、司令の完了、任の失敗、連続日数を撃つ |
| 携帯から陣 | 送った文が将軍の inbox へ「申し出」として入る |

```yaml
# config/settings.yaml
notify:
  ntfy:
    base: https://ntfy.example.org     # 省けば https://ntfy.sh
    topic: 長く推測しにくい名
```

合鍵は環境変数から取る（`NTFY_TOKEN`、または `NTFY_USER` と `NTFY_PASS`）。
**設定ファイルには書かない。**

理由は「公開しているから」ではない。
**設定と履歴が、そもそも秘密の置き場ではないからである。**
private でも clone され、log に残り、後から公にもなる。
可視の状態に依った守りは、可視が変わった日に崩れる。

> topic は合鍵そのものである。
> 知る者は誰でも読め、誰でも書ける。
> 短い名やありふれた名は honden が起動時に戒める。
> `config/settings.yaml` は `.gitignore` で除外してある。

受け口は来た文を司令として扱わない。
topic 一枚で届いた文には錨も素性の確かめも門も通っていないので、将軍の inbox へ入れるだけにする。
動くのは将軍で、その手はすべて門を通る。
宛先も将軍に固定してある。
文で宛先を名乗れるようにすれば、合鍵一枚で足軽へ直に命じられることになるからである。

出陣は topic が設定されている時だけ耳を立てる。

---

## 殿の task（SayTask）

陣の司令とは別の、人ひとりの一覧である。
家老を通さない。

```bash
honden say                       # 残りと連続日数
honden say add <<'EOF'
title: 鍵の入れ替え
due: 2026-09-01
EOF
honden say done VF-003
honden say import --from <旧 tasks.yaml>    # 何度打っても同じ
```

済ませた日を連続に数える。
**同じ日に二度は数えない。**
数の嘘を作らないためである。

---

## 隔離（床）

足軽の CLI を、網と file を縛った名前空間の中で起こせる。
**書かなければ何も起きない**（既定は今の状態）。

```yaml
isolation:
  level: bwrap                 # none | bwrap | systemd-run(予約) | lxc(予約)
  net:
    default: deny
    allow: [tcp/443]           # 許した TCP の口だけ。outbound なら外へ全開
  fs:
    default: deny
    write: [/path/to/repo, "~/.honden"]
```

母屋の loopback（127.0.0.1 で待つ常駐の口）へは届かず、外へは届く。
口の粒度は Landlock（honden-cage）、母屋の隔ては pasta、束ねは bwrap。
CLI の起動に要る道（~/.claude など）は出陣が自動で足し、
rw の道に .git があれば hooks と config だけ ro で重なる（commit はできる）。

効き目は `honden isolate check` で測る——旗ではなく、**中から何に届くか**を、
陰性対照つきで見る。頼んで得られない構え（予約語の段、縛れない規則、道具の不在）は
黙って弱い方へ倒れず、起動を拒む。詳細は Issue #12 に実測ごと記してある。

## 設定

| | |
|---|---|
| `config/settings.yaml` | 顔ぶれ、CLI、モデル、報せの宛先。追跡しない（topic を含むため） |
| `~/.honden/honden.db` | 正本。`--db` か `HONDEN_DB` で移せる |
| `HONDEN_SESSION_SHOGUN` / `HONDEN_SESSION_AGENTS` | セッション名（既定 `honden` と `honden-agents`） |
| `HONDEN_TMUX_SESSION` | 芯の射程。将軍のセッションも含める |
| `HONDEN_DASHBOARD_PORT` / `HONDEN_DASHBOARD_HOST` | 窓の口（既定 8788 と 127.0.0.1） |

```bash
honden config                    # 在り処と上の段
honden config get notify.ntfy.topic
honden paths                     # 正本、合図、錠の道（一箇所で決めている）
```

---

## 新しくする

```bash
honden version              # いまの版
honden update --check       # 出ているか見るだけ
honden update --yes         # 取り替える
```

出し物（GitHub Releases）から五本を降ろし、`SHA256SUMS` と照らして置く。
**一つでも違えば一つも置かない。**
半分だけ新しい `bin/` は、どちらの版とも違う物になるからである。
置き方は `mv` なので、走っている芯は古い実体を持ったまま生き、次に立つときから新しくなる。

### 署名

`SHA256SUMS` は cosign の keyless（Sigstore）で署名してある。
**鍵は存在しない。**
出すときに GitHub Actions の OIDC で身元を示し、Fulcio が短命の証書を出し、Rekor（公の台帳）に跡が残る。
秘密鍵がどこにも無いので、盗まれる物も回す物も無い。

署名するのは `SHA256SUMS` 一枚だけである。
binary はその紙で縛られているので、紙を縛れば全部が縛られる。

```
署名 → SHA256SUMS → 各 binary
```

`honden update` は既定でこれを検め、通らなければ一つも置かない。
`cosign` が無ければ降ろすことを断る。
「あれば検める」にすると、無い機体では黙って素通りになるからである。
どうしても急ぐときの抜け道は `--insecure-skip-signature`（長く醜い名にしてある）。

手で検めるなら次のようにする。

```bash
cosign verify-blob \
  --bundle SHA256SUMS.cosign.bundle \
  --certificate-identity-regexp '^https://github\.com/sousuke0422/honden/\.github/workflows/release\.yml@refs/tags/' \
  --certificate-oidc-issuer 'https://token.actions.githubusercontent.com' \
  SHA256SUMS
sha256sum -c SHA256SUMS
```

> **身元の指定を省いてはならない。**
> 省くと、Sigstore で署名された物なら誰の物でも通る。
> 誰でも自分の workflow で署名できるので、それは検めになっていない。
> 「署名がある」は「我らが署名した」ではない。
> 札（`refs/tags/`）に縛るのも同じ理由である。
> 枝から走らせた物を認めれば、枝へ書ける者が通る署名を作れてしまう。

#### cosign は v3 以上が要る

束の形が版で変わる。
出す側は v3 で署名し、v3 の束を書く。
v2 の cosign はそれを素では読めない。

ここが罠になる。
**同じ `apt install cosign` でも、入る物が違う。**

| 出どころ | 版 |
|---|---|
| Ubuntu 26.04 の archive | 2.6.2 |
| [WakeMeOps](https://docs.wakemeops.com/packages/cosign/)（upstream の binary を deb に詰め直す第三者 repo） | 3.1.3 |

外からは見分けられない。
だから honden は順で当てようとせず、入れてから検める。
足りなければ次の手（brew か dnf）へ回る。

honden は版まで見て、古ければ告げて止まる（版が読めない時も止まる）。
黙って素通りにはしない。
`HONDEN_COSIGN` で別の場所を指せる。

仕度が cosign を入れるときは、Linux でも brew を先に試す。
brew は上流に近いからである。
ただしこれは当たる率を上げるだけの前置きで、決め手は入れた後の検めである。
土台の道具（tmux や git の類）は逆に土地の手を先に試す。
brew は `/home/linuxbrew` に入り、土地の物を覆い隠すからである。
順は `bash scripts/first_setup.sh --pkg-order` で見られる。

#### 使う側にも cosign が要るのか

**降ろすなら要る。建てるなら要らない。**

| やり方 | cosign | なぜ |
|---|---|---|
| `first_setup.sh --build` / `bun run build:all` | 不要 | 何も降ろさない。検める物が無い |
| `first_setup.sh --fetch` | 要る | 出来上がった binary を置くので |
| `honden update` | 要る | 同上 |

初回の仕度でも同じく効く。
cosign が無ければ、仕度はまず入れてよいかを訊く（`brew`、`apt`、`dnf`。tmux や curl と同じ扱い）。
断られるか、入れられなければ `--fetch` は断る。
その断り文はまず `--build` を勧める。
そちらは cosign を一切要さず、しかもより確かである（clone した source そのものから建てるので、出し物を信じる必要すらない）。

##### 信の根はどこにあるか

`--build` の信の根は `git clone`、すなわち GitHub と TLS である。
`--fetch` も入口は同じで、身元を縛る正規表現は clone した script の中にある。

では署名は何を足しているのか。
**後から差し替えられないこと**と、公の台帳（Rekor）に跡が残ることである。
TLS は「いま通信している相手」しか守らない。
署名は「この紙は、あの日あの札から走った我らの workflow が出した」を、後から誰でも確かめられる形で残す。

だから cosign を入れるのは、降ろした物を信じる前に一度だけ払う手間であって、毎回の負担ではない。
それが厭なら `--build` を選べばよい。
逃げ道ではなく、むしろ堅いほうの道である。

### 出し方

札（`v0.2.0` の形）を打つと GitHub Actions が二つの土地（linux-x64 と linux-arm64）で建てて出す。

**macOS 向けは配っていない。**
芯（`honden-watch`）は inotify ひとつで書いてあり、Linux にしか実装がない（kqueue は別の普請）。
`honden update` も `--fetch` も、macOS では「配っていない」と正直に断る。
404 を掴ませるよりそのほうが親切である。

出す前に札と `src/version.ts` の版を照らし、食い違えば出さない。
揃え忘れは必ず起きるので、人ではなく機械に拒ませる。

### 仮の版（rc、beta、alpha）

版の比べは SemVer 2.0.0 の順序に従う。
ゆえに次がすべて正しく出る。

```
1.0.0-alpha < 1.0.0-alpha.1 < 1.0.0-alpha.beta < 1.0.0-beta
            < 1.0.0-beta.2  < 1.0.0-beta.11    < 1.0.0-rc.1 < 1.0.0
```

- **仮の版は、同じ数の正式版より低い**：`1.0.0-rc.1` を使っていれば、`1.0.0` が出たときに「新しいものがある」と分かる
- **数の札は数として比べる**：`beta.11` は `beta.2` より新しい（字で比べると逆になる）
- 読めない札（`latest`、`v1.2`、頭に 0 の付いた `01.2.3`）は「新しくない」と見る。壊れた札ひとつで全員が降りてこないようにするためである

そして `-` を含む札は prerelease として出す。
GitHub の `/releases/latest` は prerelease を外して返すので、正式版が一つでも出ておれば、`honden update` に alpha が降ってくることはない。
正式版が一つも無い間（`/releases/latest` が 404 の間）だけは、`honden update` も `scripts/first_setup.sh --fetch` も、一覧から draft を除いた最新（仮の版を含む）を採り、降ろす前に「仮の版を降ろす」と一行で知らせる。署名と数の検めは正式版と同じに通す。
試すときは手で降ろす。

---

## global の git hooks

全 repo に効く `~/.git-hooks` の hook（Assisted-by の付与・Cursor の共著落とし）は `.githooks/global/` と `.githooks/lib/` が正本である。
据え方・戻し方は `scripts/setup_global_githooks.sh --help` に在る。

---

## 困ったとき

| | |
|---|---|
| 合図が届かない | `shutsujin_departure.sh status` で芯を見る。`HONDEN_TMUX_SESSION` に将軍の陣が入っているか |
| 窓が開かない | 口が塞がっていないか（既定 8788）。`X-Honden` を返すのが自分の窓 |
| 携帯へ届かない | `honden notify --dry-run` で撃つ物を見る。topic が設定にあるか |
| 携帯から届かない | 耳の窓（`ntfy`）が陣に立っているか。topic が無ければ立たない |
| 名簿が空と言われる | `honden roster sync --settings …` を先に |
| 門に止められた | `honden guard appeal`。同じ紋様が続くなら `honden guard denials` で誤検知を疑う |
| 正本を壊した | `~/.honden/backups` に出陣ごとの写しがある |
| 降ろした物が検めを通らない | 一つも置かれていない。網の途中か、出し物が壊れている。`--build` で建てる手もある |
| cosign が無いと言われる | 仕度は「入れてよいか」を先に訊く（brew、apt、dnf）。断れば `--build` を勧める。そちらは cosign が要らない |
| cosign が古いと言われる | 素の apt は v2 のことがある（Ubuntu 26.04 は 2.6.2）。brew か [WakeMeOps](https://docs.wakemeops.com/packages/cosign/) で v3 を入れるか、`--build` で建てる |

`bun test`（単体）と `bats tests/`（出陣の書）で確かめられる。

---

## なぜ新しく起こしたか

上流の `yohey-w/multi-agent-shogun` は、作者自身が現状維持を宣言している。
2026-08-06 の README 追記で後継として案内されているのは `kagemusha` で、そちらは 10 体の軍勢を畳んで単一エージェントに寄せた設計になっている。

その結論は採らない。
軍勢は実際に成果を出しており、畳む理由がこちらには無い。

一方で、上流に追いつく先が無くなったことで bash と YAML を守る理由も消えた。
それがこのリポジトリの動機になる。

## 何を継ぎ、何を書き換えるか

| | |
|---|---|
| 継ぐ | `instructions/` の役割定義、禁止事項、報告と品質確認の流れ。文章なので移送費用がかからない |
| 継ぐ | tmux による多重化。動いているものを置き換える理由が無い |
| 書き換える | 受け渡し (inbox)、キュー、監視、フック。型と試験のある層へ |
| 借りる | `kagemusha` を submodule で pin。判断蒸留のループだけを使う |

## 動作モデル

出陣 (`shutsujin_departure.sh`) が組み上げる形。数値は桁で書く。実数は機体と
軍勢の数で動くので、比のほうが長持ちする。

```
                        SQLite の正本  ←── 全員がここへ書く
                             │
                        <正本>.signal  ←── 書いた者が触る
                             │ inotify
tmux server                  ▼
├─ session shogun      honden-watch（芯）── tmux send-keys ──┐
│   └─ main    bash → CLI（将軍）  ←──────────────────────────┤
└─ session honden-agents                                        │
    ├─ agents  bash → CLI（家老・足軽 N・軍師） ←─────────────┘
    ├─ core    bash（輪）→ honden-watch      ← 合図の芯 (Rust)
    └─ viewer  bash（輪）→ honden dashboard  ← 戦況の窓 (Bun)
```

矢印は二種類ある。ツリーの枝は**親子**、`←──` は**合図**。合図は正本を経て
芯から出るので、親子とは向きも経路も違う。

ペインの数だけ bash が立ち、その上に CLI が 1 体ずつ乗る。セッション名は
既定で `honden` / `honden-agents`、`HONDEN_SESSION_SHOGUN` と
`HONDEN_SESSION_AGENTS` で変えられる。

エージェント同士は直接つながらない。やり取りは正本を経由し、変化を芯が拾って
tmux 越しに起こす。通信路は正本 1 つだけになる。

これは決めであり、門（`honden guard`）でも支えている。他人のペインへ手を入れる
tmux の副命令（`send-keys` / `respawn-pane` / `paste-buffer` / `run-shell` など）は
D014 で塞いである。読む側（`capture-pane` / `list-panes`）は塞がない。

芯の射程は `HONDEN_TMUX_SESSION` で切られる。出陣は将軍のセッションも含めて
渡す。
含めないと将軍だけ合図の射程外になり、直訴も夜間の escalation も静かに届かなくなる。

### 重さの比

| | 桁 | 数 |
|---|---|---|
| honden の芯 (Rust) | 単位 MiB | 1 |
| honden の窓 (Bun) | 数十 MiB | 1 |
| エージェントの CLI | 数百 MiB 〜 1 GiB 超 | 軍勢の数だけ |
| CLI が抱える MCP | 各 数十〜百 MiB | 1 体あたり 2〜4 本 |

**差配層は、差配される側より 2 桁小さい。** 実測では軍勢 9 体の陣で 0.7%
だった。この比は軍勢の数で動く。honden 側はほぼ一定なので、体数が減れば
比は上がる。ここから 2 つ出る。

1. honden 自身の軽量化に伸びしろは無い。効くのは常駐させる軍勢の数と、
   各 CLI が抱える MCP の本数のほう。
2. 旧環境がエージェントごとに立てていた watcher を芯 1 本に畳んだ利得は、
   バイト数ではなく**見張る対象の数**にある。1 本なら生死を 1 つ確かめれば済む。

### 常駐の作法

芯も窓も `while` の輪の中に置く。落ちたら立ち直る。ただし諦め方が違う。

どちらも `@honden` の印がある陣にしか接がない。印の無い同名セッションには
接がず、別の名で立てるよう促して止まる。

- **芯は諦めない。** 芯が黙ると合図が誰にも届かず、しかも静かに止まる。
  気づけない故障なので、立ち直り続けるほうが害が小さい。
- **窓は数回で諦める。** 窓の故障は「頁が開かない」として即座に見える。
  直らない失敗を数秒ごとに刷り続けても誰も救われないので、骸を残して止まる。
  残った窓が記録になる。

### 素性の確かめ方

名前で判断しない。`honden-agents` という名のセッションが自分のものとは限らない。

| 確かめたいもの | 見るもの |
|---|---|
| この陣は自分のものか | セッションの `@honden`（値は repo の絶対パス） |
| 窓は生きているか | 応答の `X-Honden` ヘッダ |
| 芯は動いているか | 見張り先（`<正本>.signal`）でプロセスを絞る |

口が塞がっている、その名の window がある、HTTP が何か返す。どれも他人で
成立する。実際、旧環境から引き継ぐつもりだった番号には別のサービスが座って
おり、既定を隣へずらすことになった。

### 撤収

出陣は組めるが、撤収は組まない。エージェントは D006 によりセッションを
畳めないので、畳むのは人の手になる。窓や芯を止めたいときも同じ。

### 測り方

```
bash shutsujin_departure.sh status   # 陣、芯、窓、門の生死
```

プロセスツリーは tmux server を根に辿れば出る。`@honden` の印と
`<正本>.signal` で自分のものだけを絞れる。

## kagemusha との関係

submodule として pin し、fork しない。

kagemusha は kit として設計されていて、実体は kit の外に置く造りになっている
(`PROJECT_ROOT` / `SSOT_DIR` / `QUEUE_FILE` はすべて外を指す)。
写してよいファイルの一覧も `manifests/scaffold.tsv` にデータとして出ている。

こちらの scripts はその作法に沿って組み立てる。

### 借りるもの

- 訂正を材料にした判断蒸留 (訂正はモデルと承認者の差分そのものなので、信号が枯れない)
- 4 層構造 (注入は薄く、参照は深く。薄い正本には行数の予算を置く)
- 閾値で焚く仕組み (材料が薄い日にモデルを焚くと、足りないとは言わずにひねり出す)
- 昇格は人間だけが行う境界

### 借りないもの

- 単一エージェントという前提
- 承認キューを主たる門とする造り (こちらには家老と軍師がいる)

### 持ち込みで弱くならないための注意

kagemusha の `config.env.example` は `AGENT_FLAGS="--dangerously-skip-permissions"` を既定にしている。
cron から無人で走る便にこの旗が付くと、prompt 層の禁止事項が効かない場所を走ることになる。

この既定はこちら側で潰し、便ごとに必要な道具だけを `--allowedTools` で挙げる。

## .gitignore について

shogun から whitelist 方式をそのまま継承している。
`*` ですべてを除外し、公開してよいものだけを明示的に許可する。

追加するファイルは、許可行を足さない限り追跡されない。
`git add -f` で迂回してはならない。

## 名前

本殿。神の座す最奥の殿。

`honmaru` (本丸) とも迷ったが、日本語環境で刀剣乱舞と城郭観光に埋もれるため避けた。
`honden` は romaji では蘭語の「犬たち」と衝突するが、想定する読み手は日本語と英語のみなので採った。

## ライセンス

**既定は MIT。** 上流の `multi-agent-shogun` も `kagemusha` も MIT で揃っている。
明示された例外を除き、この repo のものはすべて MIT で配る。

### 上流への謝辞

honden は `yohey-w/multi-agent-shogun`（MIT）の流れを汲む。
考え方と作法を受けただけでなく、**上流の表現をそのまま引き継いだ品が三つある**。

| 品 | 引き継いだ量 |
|---|---|
| `config/opencode-permissions.yaml` | 3,726 字すべて。一字も違わない |
| `.gitignore` | 上流 4,981 字のうち 4,952 字 |
| `instructions/common/forbidden_actions.md` | 上流 2,459 字のうち 1,421 字。禁じ手の表が骨格 |

MIT は、実質的な部分を配るときに著作権表示を残すことを求めている。
`LICENSE` に yohey-w の表示を並べ、`NOTICE` に引き継いだ範囲を書いたのはこれによる。

上流はさらに [Claude-Code-Communication](https://github.com/Akira-Papa/Claude-Code-Communication)（Akira-Papa）を出所として挙げている。
honden がそこから直に引き継いだ品は確認していないが、系譜としてここに記す。

### 見分け方は `NOTICE.md` の有無

| | |
|---|---|
| `NOTICE.md` が**無い** | この repo の MIT。`sousuke0422` が権利者 |
| `NOTICE.md` が**在る** | 他所から来たもの。**免許はその紙に書いてある** |

**「紙が在る＝MIT ではない」ではない。**
はじめそう書いたが、誤りであった（点検が釣った・2026-09-01）。
`skills/vendor/find-skills` は MIT だが、権利者は Vercel であって
こちらではない。**免許の名が同じでも、権利者が違えば別の免許である。**

置き場では見分けない。`skills/vendor/` に在るか直下かは
**「追える上流があるか」**の別であって、免許の別ではない
（`skills/README.md` に三つの別を書いてある）。

いまの例外は四つ。

| | 免許 |
|---|---|
| `skills/vendor/find-skills` | MIT（vercel-labs/skills を丸ごと） |
| `skills/vendor/japanese-tech-writing` | Unlicense（k16shikano の gist を丸ごと。公有ゆえ条件は無い） |
| `skills/vendor/skill-creator` | MIT（yohey-w/multi-agent-shogun を丸ごと。権利者は上流） |
| `skills/vendor/gh-stack` | MIT（github/gh-stack の skills/gh-stack を丸ごと。権利者は GitHub, Inc.） |
| `skills/honden-review` | **Apache-2.0**（gemini-cli-extensions / anthropics / openai の code-review を混ぜた派生） |

`skills/honden-review` を MIT で配ることはできない。
Apache-2.0 は再許諾を許しておらず、他者の寄与を MIT へ付け替える権をこちらは持たないためである。
各 `NOTICE.md` に出所、版、免許、**こちらが変えた箇所**が書いてあり、Apache-2.0 のものは免許の全文（`LICENSE`）も隣に置いてある。
