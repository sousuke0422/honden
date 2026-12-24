//! `Native`（Linux なら inotify、macOS なら kqueue）が守る約束を、実の OS で撃つ試験。
//!
//! 同じ試験が両方の土地で同じ形で通る。`fake` の約束（何も来なければ
//! `timeout` ぶん眠る）を、実の実装でも縛る。
//!
//! 時間に依るので、待ちは長めに取る。回る数は必ず有限にする
//! （無限に回して機械を焼いた前例がある）。

use super::{Native, Oal, Watch};
use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};

/// 試験ごとに別の置き場を作る（並べて走っても混ざらぬ）。
fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("honden-watch-contract-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

const LONG: Duration = Duration::from_millis(3000);

#[test]
fn 何も来なければ_timeout_ぶん眠って返る() {
    let dir = scratch("sleep");
    let f = dir.join("x.signal");
    fs::write(&f, "1").unwrap();
    let mut w = Native.watch(&[f]).unwrap();

    // 書いた時の通知が残っておれば先に吸う
    let _ = w.wait(Some(Duration::from_millis(200))).unwrap();

    let t0 = Instant::now();
    let got = w.wait(Some(Duration::from_millis(400))).unwrap();
    let took = t0.elapsed();
    let _ = fs::remove_dir_all(&dir);

    assert!(!got, "何も起きておらぬのに来たと言う");
    assert!(took >= Duration::from_millis(350), "眠らずに返った（{took:?}）。上の層が空回りする");
}

#[test]
fn 合図の_file_を書くと起きる() {
    let dir = scratch("write");
    let f = dir.join("x.signal");
    fs::write(&f, "1").unwrap();
    let mut w = Native.watch(std::slice::from_ref(&f)).unwrap();
    let _ = w.wait(Some(Duration::from_millis(200))).unwrap();

    fs::write(&f, "2").unwrap();
    let got = w.wait(Some(LONG)).unwrap();
    let _ = fs::remove_dir_all(&dir);
    assert!(got, "書き込みを拾えておらぬ");
}

#[test]
fn 消して作り直されても見張り続ける() {
    let dir = scratch("recreate");
    let f = dir.join("x.signal");
    fs::write(&f, "1").unwrap();
    let mut w = Native.watch(std::slice::from_ref(&f)).unwrap();
    let _ = w.wait(Some(Duration::from_millis(200))).unwrap();

    // 合図の口を消して作り直す。新しい inode には何も付いておらぬ。
    fs::remove_file(&f).unwrap();
    fs::write(&f, "2").unwrap();
    // 消えたことの通知を吸う（ここで付け直しが走る）
    let first = w.wait(Some(LONG)).unwrap();
    assert!(first, "消えたことに気づけておらぬ");
    // 付け直しの後の通知が残っておれば吸う
    let _ = w.wait(Some(Duration::from_millis(200))).unwrap();

    // 新しい inode へ書く。付け直しておらねば、ここで黙る。
    fs::write(&f, "3").unwrap();
    let got = w.wait(Some(LONG)).unwrap();
    let _ = fs::remove_dir_all(&dir);
    assert!(got, "作り直された後の書き込みを拾えておらぬ");
}

#[test]
fn 親の_dir_を作り直されても見張り続ける() {
    let dir = scratch("parent");
    let f = dir.join("x.signal");
    fs::write(&f, "1").unwrap();
    let mut w = Native.watch(std::slice::from_ref(&f)).unwrap();
    let _ = w.wait(Some(Duration::from_millis(200))).unwrap();

    // 親ごと消して作り直す。子も親も新しい inode になる。
    fs::remove_dir_all(&dir).unwrap();
    fs::create_dir_all(&dir).unwrap();
    fs::write(&f, "2").unwrap();
    let first = w.wait(Some(LONG)).unwrap();
    assert!(first, "親が消えたことに気づけておらぬ");
    let _ = w.wait(Some(Duration::from_millis(200))).unwrap();

    fs::write(&f, "3").unwrap();
    let got = w.wait(Some(LONG)).unwrap();
    let _ = fs::remove_dir_all(&dir);
    assert!(got, "親を作り直された後の書き込みを拾えておらぬ");
}

#[test]
fn 見張れる先が一つも無ければ断る() {
    assert!(Native.watch(&[PathBuf::from("/そのような先は無い")]).is_err());
}

#[test]
fn 二重起動は錠で防ぎ_落とせば解ける() {
    let dir = scratch("lock");
    let lock = dir.join("x.lock");
    let first = Native.single_instance(&lock).unwrap();
    assert!(first.is_some(), "最初の者が握れておらぬ");
    let second = Native.single_instance(&lock).unwrap();
    assert!(second.is_none(), "握られておるのに二つ目が握れた");
    drop(first);
    let third = Native.single_instance(&lock).unwrap();
    assert!(third.is_some(), "落とした後に握り直せぬ");
    let _ = fs::remove_dir_all(&dir);
}
