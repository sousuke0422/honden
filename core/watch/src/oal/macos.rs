//! macOS 向けの実装。kqueue（EVFILT_VNODE）+ flock(2) + std::process。
//!
//! 振る舞いは `linux.rs`（inotify）と同じ約束を守る:
//! 何も来なければ `timeout` ぶん眠る・どの名が動いたかは返さぬ・
//! 起きるたびに付け直す・親も見る・付け直しに失敗しても倒れぬ。

use super::macos_sys::{FileLock, Kqueue, Target, NOTE_DELETE, NOTE_EXTEND, NOTE_RENAME, NOTE_WRITE};
use super::{HookOut, Oal, Watch};
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

pub struct Macos;

pub struct MacosWatch {
    kq: Kqueue,
    /// 開いておる口。**落とすと見張りも外れる**ゆえ、付け直しの間も持ち続ける。
    targets: Vec<Target>,
    /// 見張る先。起きるたびに付け直すために持つ。
    paths: Vec<PathBuf>,
    /// 見張る先の**親**。消えて作り直された時に気づくために持つ。
    dirs: Vec<PathBuf>,
    /// 付け直しに続けて失敗しておるか。黙って死なぬために数える。
    blind: u32,
}

/// 見る事柄。書き込み・伸び・消え・名の替わり。
///
/// inotify の `IN_MODIFY | IN_CLOSE_WRITE | IN_MOVED_TO | IN_CREATE | IN_DELETE_SELF |
/// IN_MOVE_SELF` に当たる。kqueue は inode ごとの見張りで、ディレクトリの
/// `NOTE_WRITE` が「中の出入り」を告げる。
const FILE_NOTES: u32 = NOTE_WRITE | NOTE_EXTEND | NOTE_DELETE | NOTE_RENAME;

/// 親を見る時の目。ディレクトリの `NOTE_WRITE` は、中の名が増えた・減った・替わった時に立つ。
/// 中の file の**書き込み**では立たぬので、同じ棚の正本や WAL の書き込みで毎回は起きぬ。
const DIR_NOTES: u32 = NOTE_WRITE;

impl MacosWatch {
    /// 見張りを付け直す。
    ///
    /// **kqueue の見張りは開いた inode に付く。** 見張っておる file が消されて
    /// 作り直されると、新しい inode には何も付いておらず、以後は静かに黙る
    /// （inotify と同じ筋）。ゆえに起きるたびに無条件で、道から開き直して付け直す。
    /// 新しい口を全部開いてから古い口を落とす——途中で失敗しても、付いておった物は残る。
    ///
    /// 付け直しに失敗しても倒れない。**芯が落ちると誰も起こせなくなる。**
    ///
    /// 子が消されて作り直される時のために、親も見る。子が居らずとも親は在るので、
    /// 作り直された折に名の増えた報せで起き、そこで付け直せる。
    fn rearm(&mut self) {
        let mut fresh: Vec<Target> = Vec::new();
        let mut failed = 0;
        for d in &self.dirs {
            match self.kq.add(d, DIR_NOTES) {
                Ok(t) => fresh.push(t),
                Err(_) => failed += 1,
            }
        }
        let mut lost = 0;
        for p in &self.paths {
            match self.kq.add(p, FILE_NOTES) {
                Ok(t) => fresh.push(t),
                Err(_) => lost += 1,
            }
        }
        // 古い口を落とす（その見張りも外れる）。新しい口が一つも取れなんだ時は、
        // 古いまま持つ——消えた inode への見張りでも、何も無いよりは良い。
        if !fresh.is_empty() {
            self.targets = fresh;
        }
        // **黙らせぬ。** 見張りが一つも付いておらぬ状態が続くのは、
        // 芯が生きたまま耳が死んでおるのと同じである。
        if lost > 0 && lost == self.paths.len() && failed == self.dirs.len() {
            self.blind += 1;
            let n = self.blind;
            if n == 1 || n.is_multiple_of(30) {
                eprintln!("見張りが一つも付いておらぬ（{n} 度目）。合図が届かぬ恐れがある");
            }
        } else {
            self.blind = 0;
        }
    }
}

impl Watch for MacosWatch {
    fn wait(&mut self, timeout: Option<Duration>) -> io::Result<bool> {
        let got = self.kq.wait(timeout)?;
        // 起きた後で付け直す。消して作り直されておっても、次からは拾える。
        self.rearm();
        Ok(got)
    }
}

impl Oal for Macos {
    type Watch = MacosWatch;
    type Guard = FileLock;

    fn watch(&self, paths: &[PathBuf]) -> io::Result<MacosWatch> {
        let kq = Kqueue::new()?;
        let mut targets: Vec<Target> = Vec::new();
        for p in paths {
            match kq.add(p, FILE_NOTES) {
                Ok(t) => targets.push(t),
                Err(e) => eprintln!("見張れぬ: {} ({e})", p.display()),
            }
        }
        if targets.is_empty() {
            return Err(io::Error::new(io::ErrorKind::NotFound, "見張れる先が一つも無い"));
        }

        // **親も見る。** 親が無ければ諦める——子が見えておるなら親は在るはずで、
        // 無いのは相対路などの例外である。
        let mut dirs: Vec<PathBuf> = Vec::new();
        for p in paths {
            if let Some(d) = p.parent() {
                if !d.as_os_str().is_empty() && !dirs.iter().any(|x| x == d) {
                    if let Ok(t) = kq.add(d, DIR_NOTES) {
                        targets.push(t);
                        dirs.push(d.to_path_buf());
                    }
                }
            }
        }

        Ok(MacosWatch { kq, targets, paths: paths.to_vec(), dirs, blind: 0 })
    }

    fn single_instance(&self, path: &Path) -> io::Result<Option<FileLock>> {
        FileLock::try_acquire(path)
    }

    fn now(&self) -> std::time::Instant {
        std::time::Instant::now()
    }

    fn run(&self, cmd: &[String]) -> io::Result<HookOut> {
        let o = Command::new(&cmd[0]).args(&cmd[1..]).output()?;
        Ok(HookOut {
            stdout: String::from_utf8_lossy(&o.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&o.stderr).into_owned(),
            ok: o.status.success(),
            status: o.status.to_string(),
        })
    }
}
