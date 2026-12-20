//! macOS 向け。libproc で系譜を辿り、kqueue で終わりを見張り、`kill(2)` で撃つ。
//!
//! # Linux との違い（守りが弱い所）
//!
//! macOS には、**process そのものを掴む fd が無い**（Linux の pidfd）。ゆえに
//! 「掴んだまま撃つ」ができず、`kill(2)` は pid の番号へ届く。検めてから撃つまでに相手が
//! 終わり、同じ番号が別の process へ渡れば、**別の process に当たりうる**。
//!
//! 窓を狭めるために次を重ねる。**閉じはせぬ。**
//!
//! 一、先に kqueue の `EVFILT_PROC`（`NOTE_EXIT`）で相手を見張る。見張った後に相手が終われば、
//!     撃つ直前の確かめで「終わった」と分かり、撃たぬ。
//! 二、系譜（pid → 親 → … → pane の根）を辿り、**全員の開始時刻と親を控える**。
//! 三、撃つ直前に全員を読み直し、一人でも違えば（別の process に替わった・親が付け替わった）撃たぬ。
//!
//! それでも、最後の確かめと `kill(2)` の間は無防備である。そこで終わって番号が渡れば当たる。
//! 取れぬ・読めぬ・食い違う時は、必ず撃たぬ側へ倒す（`lineage.rs`）。

use crate::lineage::{self, Link, ProcInfo, ProcSource, Refusal};
use std::io;

/// libproc（`proc_pidinfo` の `PROC_PIDTBSDINFO`）で読む。
pub struct LibProc;

impl ProcSource for LibProc {
    fn info(&self, pid: i32) -> Option<ProcInfo> {
        info(pid)
    }
}

/// `pid` の親と開始時刻。読めぬ（居らぬ・権が無い・返りが短い・別の pid が返る）なら `None`。
pub fn info(pid: i32) -> Option<ProcInfo> {
    if pid <= 0 {
        return None;
    }
    // SAFETY: 全て 0 の構造体は proc_bsdinfo として有効（数と文字の並びだけ）。
    let mut bsd: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
    // SAFETY: bsd は自分のもので、大きさも渡している。
    let n = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDTBSDINFO,
            0,
            &mut bsd as *mut libc::proc_bsdinfo as *mut libc::c_void,
            size,
        )
    };
    // 失敗は 0 か負。短い返りも信じぬ。
    if n != size {
        return None;
    }
    // 問うた番号と返りの番号が違えば信じぬ。
    if bsd.pbi_pid as i32 != pid {
        return None;
    }
    Some(ProcInfo { ppid: bsd.pbi_ppid as i32, start: (bsd.pbi_start_tvsec, bsd.pbi_start_tvusec) })
}

/// 相手の終わりを見張る口（kqueue の `EVFILT_PROC` + `NOTE_EXIT`）。落とすと閉じる。
pub struct ExitWatch {
    kq: libc::c_int,
}

impl ExitWatch {
    /// `pid` を見張り始める。**居らぬ・権が無い時は `Err`**（撃たぬ）。
    pub fn register(pid: i32) -> io::Result<Self> {
        // SAFETY: 引数は無い。返り値は fd か -1。
        let kq = unsafe { libc::kqueue() };
        if kq < 0 {
            return Err(io::Error::last_os_error());
        }
        let watch = ExitWatch { kq };
        let change = libc::kevent {
            ident: pid as libc::uintptr_t,
            filter: libc::EVFILT_PROC,
            flags: libc::EV_ADD | libc::EV_ONESHOT,
            fflags: libc::NOTE_EXIT,
            data: 0,
            udata: std::ptr::null_mut(),
        };
        // SAFETY: change は 1 要素の配列として渡す。取り出しは求めぬ（nevents = 0）。
        let rc = unsafe { libc::kevent(kq, &change, 1, std::ptr::null_mut(), 0, std::ptr::null()) };
        if rc < 0 {
            return Err(io::Error::last_os_error()); // watch が落ちて kq も閉じる
        }
        Ok(watch)
    }

    /// 見張り始めてから、相手が終わったか。**読めぬ・誤りの印が付いた時は `Err`**（撃たぬ）。
    pub fn exited(&self) -> io::Result<bool> {
        // SAFETY: 全て 0 の kevent は有効。
        let mut out: libc::kevent = unsafe { std::mem::zeroed() };
        let zero = libc::timespec { tv_sec: 0, tv_nsec: 0 };
        // SAFETY: out は 1 要素で、零の待ちで即座に返る。
        let n = unsafe { libc::kevent(self.kq, std::ptr::null(), 0, &mut out, 1, &zero) };
        if n < 0 {
            return Err(io::Error::last_os_error());
        }
        if n == 0 {
            return Ok(false);
        }
        if out.flags & libc::EV_ERROR != 0 {
            return Err(io::Error::from_raw_os_error(out.data as i32));
        }
        Ok(out.fflags & libc::NOTE_EXIT != 0)
    }
}

impl Drop for ExitWatch {
    fn drop(&mut self) {
        // SAFETY: 自分で開いた fd を一度だけ閉じる。
        unsafe { libc::close(self.kq) };
    }
}

/// 撃てなんだ・撃たなんだ理由。
#[derive(Debug)]
pub enum Stop {
    /// 系譜の検めで断った（`lineage` の拒み）。
    Refused(Refusal),
    /// 見張りを立てられぬ（居らぬ・権が無い）。
    NoWatch(io::Error),
    /// 見張りを立てた後で相手が終わっておった。番号が渡っておるかもしれぬので撃たぬ。
    Exited,
    /// 見張りの読みが誤った。読めぬものは通さぬ。
    WatchFailed(io::Error),
    /// `kill(2)` が誤った。
    Send(io::Error),
}

/// 己の pane の下（`root` の子孫）にある `pid` へだけ信号を送る。
///
/// 順は **見張る → 辿って控える → 照らし直す → 終わっておらぬか見る → 撃つ**。
/// どの段も、取れぬ・読めぬ・食い違うなら `Err` で、信号は送らぬ。
pub fn signal_descendant<S: ProcSource>(src: &S, root: i32, pid: i32, sig: i32) -> Result<(), Stop> {
    let watch = ExitWatch::register(pid).map_err(Stop::NoWatch)?;
    let links: Vec<Link> = lineage::descends_from(src, pid, root).map_err(Stop::Refused)?;
    // 一行は、撃つ前に必ず出す（守りが Linux より弱い事）
    eprintln!("  ▲ macOS では pid の使い回しの窓が残る（Linux の pidfd ほど堅くない）。開始時刻と親を照らして撃つ");
    lineage::unchanged(src, &links).map_err(Stop::Refused)?;
    match watch.exited() {
        Ok(false) => {}
        Ok(true) => return Err(Stop::Exited),
        Err(e) => return Err(Stop::WatchFailed(e)),
    }
    // SAFETY: pid は 1 以上で、検めた一人だけを指す。
    let rc = unsafe { libc::kill(pid as libc::pid_t, sig as libc::c_int) };
    if rc == 0 {
        Ok(())
    } else {
        Err(Stop::Send(io::Error::last_os_error()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::process::ExitStatusExt;
    use std::process::{Child, Command};
    use std::time::{Duration, Instant};

    /// 試験で起こす子。落ちても残らぬよう、drop で止め、長くても 30 秒で自ら終わる。
    struct Sleeper(Child);

    impl Sleeper {
        fn spawn() -> Self {
            Sleeper(Command::new("sleep").arg("30").spawn().expect("sleep を起こせぬ"))
        }
        fn pid(&self) -> i32 {
            self.0.id() as i32
        }
    }

    impl Drop for Sleeper {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    fn me() -> i32 {
        std::process::id() as i32
    }

    #[test]
    fn libproc_は己の親と開始時刻を返す() {
        let i = info(me()).expect("己が読めぬ");
        assert_eq!(i.ppid, unsafe { libc::getppid() });
        assert_ne!(i.start, (0, 0));
        // 居らぬ番号・不正な番号は読めぬ
        assert!(info(0).is_none());
        assert!(info(-1).is_none());
    }

    #[test]
    fn 己の子は系譜で辿れる() {
        let c = Sleeper::spawn();
        let links = lineage::descends_from(&LibProc, c.pid(), me()).unwrap();
        assert_eq!(links.iter().map(|l| l.pid).collect::<Vec<_>>(), vec![c.pid(), me()]);
        assert_eq!(lineage::unchanged(&LibProc, &links), Ok(()));
    }

    #[test]
    fn 子孫でない者は断る() {
        let parent = unsafe { libc::getppid() };
        // 己の親は祖先であって、子孫ではない
        assert_eq!(lineage::descends_from(&LibProc, parent, me()).unwrap_err(), Refusal::Outside);
    }

    #[test]
    fn 食い違った開始時刻を控えに持てば撃たぬ() {
        let c = Sleeper::spawn();
        let mut links = lineage::descends_from(&LibProc, c.pid(), me()).unwrap();
        links[0].info.start.1 += 1; // 控えが、いまの素性と違う
        assert_eq!(lineage::unchanged(&LibProc, &links), Err(Refusal::Changed(c.pid())));
    }

    #[test]
    fn 子孫は撃てて_信号が届く() {
        let mut c = Sleeper::spawn();
        let pid = c.pid();
        signal_descendant(&LibProc, me(), pid, libc::SIGTERM).expect("子孫を撃てぬ");
        let status = c.0.wait().unwrap();
        assert_eq!(status.signal(), Some(libc::SIGTERM));
    }

    #[test]
    fn 根の下におらぬ者は撃たぬ() {
        let mut target = Sleeper::spawn();
        let other = Sleeper::spawn();
        // 根を「別の子」と名乗れば、target はその下に居らぬ
        let err = signal_descendant(&LibProc, other.pid(), target.pid(), libc::SIGTERM).unwrap_err();
        assert!(matches!(err, Stop::Refused(Refusal::Outside)), "{err:?}");
        // 撃たれておらぬ（まだ走っておる）
        assert!(target.0.try_wait().unwrap().is_none());
    }

    #[test]
    fn 己の親も撃たぬ() {
        let parent = unsafe { libc::getppid() };
        let err = signal_descendant(&LibProc, me(), parent, libc::SIGTERM).unwrap_err();
        assert!(matches!(err, Stop::Refused(_) | Stop::NoWatch(_)), "{err:?}");
    }

    #[test]
    fn 居らぬ番号は断る() {
        // 使われておらぬ高い番号（macOS の pid の上限は 99999）
        let err = signal_descendant(&LibProc, me(), 99_990, libc::SIGTERM).unwrap_err();
        assert!(matches!(err, Stop::NoWatch(_) | Stop::Refused(_)), "{err:?}");
    }

    #[test]
    fn 終わりの見張りは終わるまで偽で_終われば真() {
        let mut c = Sleeper::spawn();
        let w = ExitWatch::register(c.pid()).unwrap();
        assert!(!w.exited().unwrap());
        let _ = c.0.kill();
        let _ = c.0.wait();
        // 終わりの通知は即座に来る。念のため 3 秒まで待つ
        let t0 = Instant::now();
        loop {
            if w.exited().unwrap() {
                break;
            }
            assert!(t0.elapsed() < Duration::from_secs(3), "終わりを拾えぬ");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn 見張りを立てた後で終わった相手は撃たぬ() {
        // 偽の読み手: 見張りと同じ pid を指すが、系譜の検めは通る。
        // 見張り（実物）が終わりを拾っておれば Exited で断る。
        struct AfterExit(i32);
        impl ProcSource for AfterExit {
            fn info(&self, pid: i32) -> Option<ProcInfo> {
                // 子と己を、固定の素性で返す（照らし直しは通る）
                if pid == self.0 {
                    Some(ProcInfo { ppid: me(), start: (1, 1) })
                } else if pid == me() {
                    Some(ProcInfo { ppid: 2, start: (2, 2) })
                } else {
                    None
                }
            }
        }
        let mut c = Sleeper::spawn();
        let pid = c.pid();
        // 先に実物で見張りを立て、終わらせてから撃つ手順を、関数の外で再現する
        let w = ExitWatch::register(pid).unwrap();
        let _ = c.0.kill();
        let _ = c.0.wait();
        let t0 = Instant::now();
        while !w.exited().unwrap() {
            assert!(t0.elapsed() < Duration::from_secs(3));
            std::thread::sleep(Duration::from_millis(20));
        }
        // 終わった後に signal_descendant を呼べば、見張りを立てる段で落ちるか、
        // 偽の系譜が通っても撃たぬ（番号は既に居らぬ）
        let err = signal_descendant(&AfterExit(pid), me(), pid, libc::SIGTERM).unwrap_err();
        assert!(matches!(err, Stop::NoWatch(_) | Stop::Exited | Stop::Send(_)), "{err:?}");
    }
}
