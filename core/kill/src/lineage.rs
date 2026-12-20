//! 系譜の検め（pid と開始時刻で辿る）。OS には依らぬ純粋な部分。
//!
//! macOS には、process そのものを掴む fd（Linux の pidfd）が無い。ゆえに macOS では
//! 「辿る → 開始時刻を控える → 撃つ直前に照らし直す」で、**別の process に当たる**
//! 恐れを狭める。窓は閉じぬ（`macos.rs` の注）。
//!
//! 読む部分（`ProcSource`）だけを OS から借り、判じは全てここに置く。偽の値で縛れるので、
//! Linux でも macOS でも同じ試験が通る。**取れぬ・読めぬ・食い違う時は、必ず「撃たぬ」側へ
//! 倒す**——どの分岐も `Err` を返し、`Ok` は「己の根へ辿れて、全員の素性が揃った」時だけ。

// Linux の実装は pidfd で掴むので、ここは使わぬ（試験では Linux でも走る）。
#![cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]

use std::collections::HashSet;

/// 系譜を辿る深さの上限。輪や深すぎる木で止まらぬため。
pub const MAX_DEPTH: usize = 24;

/// process の開始時刻（秒・マイクロ秒）。同じ pid でも別の process なら変わる。
pub type Start = (u64, u64);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProcInfo {
    pub ppid: i32,
    pub start: Start,
}

/// process の素性を読む物。読めぬ時は `None`（居らぬ・権が無い・形が違う、全て同じに扱う）。
pub trait ProcSource {
    fn info(&self, pid: i32) -> Option<ProcInfo>;
}

#[derive(Clone, Copy, Debug)]
pub struct Link {
    pub pid: i32,
    pub info: ProcInfo,
}

/// 撃たぬ理由。**どれも「撃たぬ」であって、先へ進める余地は無い。**
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// その pid の素性が読めぬ（居らぬ・権が無い・開始時刻が取れぬ）。
    Unreadable(i32),
    /// 根へ辿り着かなんだ（己の pane の下におらぬ・親が途切れた・輪）。
    Outside,
    /// 辿る深さが上限を超えた。
    TooDeep,
    /// 撃つ直前に照らし直したら、親か開始時刻が食い違った（別の process かもしれぬ）。
    Changed(i32),
}

impl Refusal {
    /// 帳へ残す印。
    pub fn reason(&self) -> &'static str {
        match self {
            Refusal::Unreadable(_) => "unreadable",
            Refusal::Outside => "outside",
            Refusal::TooDeep => "too-deep",
            Refusal::Changed(_) => "changed",
        }
    }
}

/// `pid` から親を辿り、`root` に当たるまでの並び（`pid` と `root` を含む）を返す。
///
/// - 途中で一人でも読めねば `Unreadable`（**読めぬ相手を通さぬ**）。
/// - 開始時刻が `(0, 0)` の者は、取れておらぬとして `Unreadable`。
/// - `root` に当たる前に親が 1 以下（init・launchd・無し）になれば `Outside`。
/// - 同じ pid を二度見れば（輪）`Outside`、`MAX_DEPTH` を超えれば `TooDeep`。
pub fn descends_from<S: ProcSource>(src: &S, pid: i32, root: i32) -> Result<Vec<Link>, Refusal> {
    let mut links: Vec<Link> = Vec::new();
    let mut seen = HashSet::new();
    let mut cur = pid;
    loop {
        if links.len() >= MAX_DEPTH {
            return Err(Refusal::TooDeep);
        }
        if !seen.insert(cur) {
            return Err(Refusal::Outside);
        }
        let info = match src.info(cur) {
            Some(i) if i.start != (0, 0) => i,
            _ => return Err(Refusal::Unreadable(cur)),
        };
        links.push(Link { pid: cur, info });
        if cur == root {
            return Ok(links);
        }
        if info.ppid <= 1 {
            return Err(Refusal::Outside);
        }
        cur = info.ppid;
    }
}

/// 撃つ直前の照らし直し。控えた全員の素性（親と開始時刻）が、いまも同じか。
///
/// 一人でも読めぬ・違えば `Changed`。pid が別の process へ渡った時も、親が付け替わった
/// （親が終わって孤児になった）時も、ここで落ちる。
pub fn unchanged<S: ProcSource>(src: &S, links: &[Link]) -> Result<(), Refusal> {
    for l in links {
        match src.info(l.pid) {
            Some(now) if now == l.info => {}
            _ => return Err(Refusal::Changed(l.pid)),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashMap;

    /// 呼ぶたびに答えを替えられる偽の表。`later` に置いた値は、二度目以降の読みで使う。
    struct Fake {
        now: RefCell<HashMap<i32, ProcInfo>>,
        reads: RefCell<HashMap<i32, usize>>,
        later: HashMap<i32, Option<ProcInfo>>,
    }

    impl Fake {
        fn new(rows: &[(i32, i32, Start)]) -> Self {
            Fake {
                now: RefCell::new(rows.iter().map(|&(p, pp, s)| (p, ProcInfo { ppid: pp, start: s })).collect()),
                reads: RefCell::new(HashMap::new()),
                later: HashMap::new(),
            }
        }
        /// `pid` の二度目以降の読みを `v` にする（`None` は読めぬ）。
        fn then(mut self, pid: i32, v: Option<ProcInfo>) -> Self {
            self.later.insert(pid, v);
            self
        }
    }

    impl ProcSource for Fake {
        fn info(&self, pid: i32) -> Option<ProcInfo> {
            let mut reads = self.reads.borrow_mut();
            let n = reads.entry(pid).or_insert(0);
            *n += 1;
            if *n >= 2 {
                if let Some(v) = self.later.get(&pid) {
                    return *v;
                }
            }
            self.now.borrow().get(&pid).copied()
        }
    }

    // 100(pane) ─ 200 ─ 300(対象)。launchd は 1。
    fn tree() -> Fake {
        Fake::new(&[(100, 1, (10, 1)), (200, 100, (20, 2)), (300, 200, (30, 3)), (999, 1, (5, 5))])
    }

    #[test]
    fn 子孫は辿れて_根までの並びが返る() {
        let links = descends_from(&tree(), 300, 100).unwrap();
        assert_eq!(links.iter().map(|l| l.pid).collect::<Vec<_>>(), vec![300, 200, 100]);
    }

    #[test]
    fn 子孫でない者は断る() {
        // 999 は launchd の子で、pane の下に居らぬ
        assert_eq!(descends_from(&tree(), 999, 100).unwrap_err(), Refusal::Outside);
        // 根の親（祖先）も子孫ではない
        assert_eq!(descends_from(&tree(), 100, 300).unwrap_err(), Refusal::Outside);
    }

    #[test]
    fn 対象が読めねば断る() {
        assert_eq!(descends_from(&tree(), 4242, 100).unwrap_err(), Refusal::Unreadable(4242));
    }

    #[test]
    fn 系譜の途中が読めねば断る() {
        // 200 が読めぬ（消えた・権が無い）。見えぬ祖先を通さぬ
        let f = Fake::new(&[(100, 1, (10, 1)), (300, 200, (30, 3))]);
        assert_eq!(descends_from(&f, 300, 100).unwrap_err(), Refusal::Unreadable(200));
    }

    #[test]
    fn 開始時刻が取れておらねば断る() {
        let f = Fake::new(&[(100, 1, (10, 1)), (300, 100, (0, 0))]);
        assert_eq!(descends_from(&f, 300, 100).unwrap_err(), Refusal::Unreadable(300));
    }

    #[test]
    fn 親が途切れて孤児になった者は断る() {
        // 親が終わると launchd(1) の子になる
        let f = Fake::new(&[(100, 1, (10, 1)), (300, 1, (30, 3))]);
        assert_eq!(descends_from(&f, 300, 100).unwrap_err(), Refusal::Outside);
    }

    #[test]
    fn 輪と深すぎる木は断る() {
        let ring = Fake::new(&[(100, 1, (10, 1)), (300, 301, (1, 1)), (301, 300, (1, 2))]);
        assert_eq!(descends_from(&ring, 300, 100).unwrap_err(), Refusal::Outside);

        let rows: Vec<(i32, i32, Start)> = (0..40).map(|i| (1000 + i, 1001 + i, (1, i as u64 + 1))).collect();
        let deep = Fake::new(&rows);
        assert_eq!(descends_from(&deep, 1000, 5).unwrap_err(), Refusal::TooDeep);
    }

    #[test]
    fn 照らし直して同じなら通る() {
        let f = tree();
        let links = descends_from(&f, 300, 100).unwrap();
        assert_eq!(unchanged(&f, &links), Ok(()));
    }

    #[test]
    fn 開始時刻が食い違えば撃たぬ() {
        // 検めた後、300 の番号が別の process（開始時刻が違う）へ渡った
        let f = tree().then(300, Some(ProcInfo { ppid: 200, start: (31, 3) }));
        let links = descends_from(&f, 300, 100).unwrap();
        assert_eq!(unchanged(&f, &links), Err(Refusal::Changed(300)));
    }

    #[test]
    fn 秒が同じでもマイクロ秒が違えば撃たぬ() {
        let f = tree().then(300, Some(ProcInfo { ppid: 200, start: (30, 4) }));
        let links = descends_from(&f, 300, 100).unwrap();
        assert_eq!(unchanged(&f, &links), Err(Refusal::Changed(300)));
    }

    #[test]
    fn 親が付け替わっても撃たぬ() {
        let f = tree().then(300, Some(ProcInfo { ppid: 1, start: (30, 3) }));
        let links = descends_from(&f, 300, 100).unwrap();
        assert_eq!(unchanged(&f, &links), Err(Refusal::Changed(300)));
    }

    #[test]
    fn 系譜の途中の者が入れ替わっても撃たぬ() {
        let f = tree().then(200, Some(ProcInfo { ppid: 100, start: (21, 2) }));
        let links = descends_from(&f, 300, 100).unwrap();
        assert_eq!(unchanged(&f, &links), Err(Refusal::Changed(200)));
    }

    #[test]
    fn 照らし直しで読めなくなれば撃たぬ() {
        let f = tree().then(300, None);
        let links = descends_from(&f, 300, 100).unwrap();
        assert_eq!(unchanged(&f, &links), Err(Refusal::Changed(300)));
    }

    #[test]
    fn 印は拒みごとに違う() {
        let reasons = [
            Refusal::Unreadable(1).reason(),
            Refusal::Outside.reason(),
            Refusal::TooDeep.reason(),
            Refusal::Changed(1).reason(),
        ];
        let uniq: HashSet<_> = reasons.iter().collect();
        assert_eq!(uniq.len(), reasons.len());
    }
}
