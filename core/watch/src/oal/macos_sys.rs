//! kqueue と flock(2) の最小の口（macOS 向け）。
//!
//! `libc` crate は足さない。要る syscall と構造体だけ自前で宣言する
//! （芯は依存を一つも持たぬ。Linux の `linux_sys.rs` と同じ筋）。
//! ここが unsafe の全部で、他の場所には一切置かない。
//!
//! 構造体の並びと数は macOS（x86_64・arm64 とも同じ）の `<sys/event.h>` のもの。

use core::ffi::{c_int, c_long, c_void};
use std::fs::File;
use std::io;
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::io::AsRawFd;
use std::path::Path;
use std::time::Duration;

// `<sys/event.h>`
const EVFILT_VNODE: i16 = -4;
const EV_ADD: u16 = 0x0001;
const EV_CLEAR: u16 = 0x0020;

pub const NOTE_DELETE: u32 = 0x0000_0001;
pub const NOTE_WRITE: u32 = 0x0000_0002;
pub const NOTE_EXTEND: u32 = 0x0000_0004;
pub const NOTE_RENAME: u32 = 0x0000_0020;

/// 開く時の旗。**見張るためだけに開く**（読み書きの権限を要さず、
/// 見張っておる間も volume の取り外しを止めぬ）。`<fcntl.h>` の `O_EVTONLY`。
const O_EVTONLY: i32 = 0x0000_8000;

// flock の操作。Linux/BSD で同じ値。
const LOCK_EX: c_int = 2;
const LOCK_NB: c_int = 4;

/// `struct kevent`。
///
/// 並びは `uintptr_t ident; int16_t filter; uint16_t flags; uint32_t fflags;
/// intptr_t data; void *udata;`。`usize`・`isize` は土地の幅（ここでは 64 bit）に
/// 従うので、数で書かずに型で書く。
#[repr(C)]
#[derive(Clone, Copy)]
struct KEvent {
    ident: usize,
    filter: i16,
    flags: u16,
    fflags: u32,
    data: isize,
    udata: *mut c_void,
}

/// `struct timespec`。macOS では `time_t` も `long` も 64 bit。
#[repr(C)]
struct Timespec {
    tv_sec: c_long,
    tv_nsec: c_long,
}

extern "C" {
    fn kqueue() -> c_int;
    fn kevent(
        kq: c_int,
        changelist: *const KEvent,
        nchanges: c_int,
        eventlist: *mut KEvent,
        nevents: c_int,
        timeout: *const Timespec,
    ) -> c_int;
    fn flock(fd: c_int, operation: c_int) -> c_int;
    fn close(fd: c_int) -> c_int;
}

/// 見張りの対象を開いた口。**落とすと見張りも外れる**（kqueue は fd が閉じれば
/// その見張りも消す）。付け直しは、新しく開いてから古い口を落とす形で行う。
pub struct Target {
    _file: File,
}

/// kqueue の口。落とすと閉じる。
pub struct Kqueue {
    fd: c_int,
}

impl Kqueue {
    pub fn new() -> io::Result<Self> {
        // SAFETY: 引数は無い。返り値は fd か -1。
        let fd = unsafe { kqueue() };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        // 子 process（手）へ口を引き継がぬ。
        set_cloexec(fd)?;
        Ok(Self { fd })
    }

    /// `path` を開いて見張りを付ける。返した `Target` を持っておる間だけ見張る。
    ///
    /// **kqueue の見張りは開いた inode に付く**（inotify と同じ）。消えて作り直された
    /// 名には、開き直すまで何も付いておらぬ。
    pub fn add(&self, path: &Path, fflags: u32) -> io::Result<Target> {
        let file = std::fs::OpenOptions::new().read(true).custom_flags(O_EVTONLY).open(path)?;
        let change = KEvent {
            ident: file.as_raw_fd() as usize,
            filter: EVFILT_VNODE,
            // EV_CLEAR: 取り出したら状態を戻す。戻さぬと同じ変化を毎回告げ続ける。
            flags: EV_ADD | EV_CLEAR,
            fflags,
            data: 0,
            udata: std::ptr::null_mut(),
        };
        // SAFETY: change は 1 要素の配列として渡す。取り出しは求めぬ（nevents = 0）。
        let r = unsafe { kevent(self.fd, &change, 1, std::ptr::null_mut(), 0, std::ptr::null()) };
        if r < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Target { _file: file })
    }

    /// 何か来るまで待つ。`None` なら永久に待つ。
    ///
    /// 返り値は「来たか」。中身は見ない——どの名が動いたかで振る舞いを
    /// 変えないので、読み捨てて構わない。
    pub fn wait(&self, timeout: Option<Duration>) -> io::Result<bool> {
        let ts = timeout.map(|d| Timespec {
            tv_sec: d.as_secs().min(i64::MAX as u64) as c_long,
            tv_nsec: d.subsec_nanos() as c_long,
        });
        let first = self.poll_once(ts.as_ref())?;
        if first == 0 {
            return Ok(false); // 時間切れ（または合図で起こされただけ）
        }
        // 溜まった分を読み捨てる。残すと次の待ちが即座に返り続けて空回りする。
        let zero = Timespec { tv_sec: 0, tv_nsec: 0 };
        while self.poll_once(Some(&zero))? > 0 {}
        Ok(true)
    }

    fn poll_once(&self, timeout: Option<&Timespec>) -> io::Result<usize> {
        let mut out = [KEvent {
            ident: 0,
            filter: 0,
            flags: 0,
            fflags: 0,
            data: 0,
            udata: std::ptr::null_mut(),
        }; 16];
        let tp = timeout.map_or(std::ptr::null(), |t| t as *const Timespec);
        // SAFETY: out は自分のもので、長さも渡している。tp は null か、この呼びの間生きる値。
        let n = unsafe { kevent(self.fd, std::ptr::null(), 0, out.as_mut_ptr(), out.len() as c_int, tp) };
        if n < 0 {
            let e = io::Error::last_os_error();
            // 合図で起こされただけなら、何も来ていないものとして扱う。
            if e.kind() == io::ErrorKind::Interrupted {
                return Ok(0);
            }
            return Err(e);
        }
        Ok(n as usize)
    }
}

impl Drop for Kqueue {
    fn drop(&mut self) {
        // SAFETY: 自分で開いた fd を一度だけ閉じる。
        unsafe { close(self.fd) };
    }
}

fn set_cloexec(fd: c_int) -> io::Result<()> {
    extern "C" {
        fn fcntl(fd: c_int, cmd: c_int, ...) -> c_int;
    }
    const F_SETFD: c_int = 2;
    const FD_CLOEXEC: c_int = 1;
    // SAFETY: 自分の fd に旗を立てるだけ。
    let r = unsafe { fcntl(fd, F_SETFD, FD_CLOEXEC) };
    if r < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// 二重起動を防ぐ錠。落とすと解ける。
///
/// ファイルを消しても解けない（inode に付くため）。プロセスが落ちれば
/// OS が解く——「錠を残したまま死ぬ」が起きないのが、印ファイルとの違い。
pub struct FileLock {
    _file: File,
}

impl FileLock {
    /// 握れたら Some。他が握っていれば None。
    pub fn try_acquire(path: &Path) -> io::Result<Option<Self>> {
        let file = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(path)?;
        // SAFETY: fd は file が生きている間だけ有効で、その間にしか使わない。
        let r = unsafe { flock(file.as_raw_fd(), LOCK_EX | LOCK_NB) };
        if r == 0 {
            return Ok(Some(Self { _file: file }));
        }
        let e = io::Error::last_os_error();
        // 他が握っておる。失敗ではない。
        // **errno の数で比べぬ**: EWOULDBLOCK は Linux で 11、macOS で 35。
        if e.kind() == io::ErrorKind::WouldBlock {
            return Ok(None);
        }
        Err(e)
    }
}
