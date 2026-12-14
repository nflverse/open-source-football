"""Summarize the original script's per-season counts without redefining outcomes."""
import csv,json,math
from collections import Counter
from pathlib import Path

METRICS = [
 ("Receive first TD","receiver_first_td","games"),
 ("Kick first TD after a TD-free drive","late_kick","late"),
 ("Receive first TD after a TD-free drive","late_rcv","late"),
 ("No TD after a TD-free drive","no_td","late"),
 ("Receiver first drive TD","receiver_drive_td","games"),
 ("Kicker first drive TD","kicker_drive_td","games"),
]
ERAS = {
 "2006–15":range(2006,2016), "2016–23":range(2016,2024),
 "2024–26*":range(2024,2027), "All seasons":range(2006,2027),
}
def pool(rows, years):
    totals=Counter()
    for year in years:
        totals.update(rows[year])
    return totals

def stats(k,n):
    p=k/n
    z=1.95996398454
    d=1+z*z/n
    mid=(p+z*z/(2*n))/d
    width=z*math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d
    return p,mid-width,mid+width

def render(k,n,ci=False):
    p,lo,hi=stats(k,n)
    c=f"{k:,}/{n:,} ({p:.1%})"
    return c+f" [{lo:.1%}–{hi:.1%}]" if ci else c

def table(rows, ci=False):
    names=["Season or era"]+[name for name,_,_ in METRICS]
    return '\n'.join(["| "+" | ".join(names)+" |","|"+"|".join(["---"]+["---:"]*len(METRICS))+"|"]+
                     ["| "+" | ".join([str(label)]+[render(row[a],row[b],ci) for _,a,b in METRICS])+" |"
                      for label,row in rows.items()])

if __name__=="__main__":
    home=Path(__file__).resolve().parent
    data=home/"data"
    rows={year:json.loads((data/f"{year}.json").read_text()) for year in range(2006,2027)}
    assert all(row["late"]==row["late_kick"]+row["late_rcv"]+row["no_td"] for row in rows.values())
    pooled={era:pool(rows, years) for era,years in ERAS.items()}
    print(table(pooled,True))
    print()
    print(table(rows))
    with (home/"nfl-kickoff-2006-2026-counts.csv").open("w",newline="") as f:
        keys=list(rows[2006])
        w=csv.writer(f)
        w.writerow(["period","kind",*keys])
        for kind,group in (("season",rows),("pooled",pooled)):
            w.writerows([period,kind,*[row[k] for k in keys]] for period,row in group.items())
    with (home/"nfl-kickoff-2006-2026-results.md").open("w") as f:
        f.write("# NFL opening kickoff and first touchdown, 2006–2026\n\n")
        f.write("NFL regular seasons only; *2026 through December 6 inclusive. The post-drive columns include only games with no touchdown by the end of the opening receiver's first offensive drive. No-TD games remain in the denominator. First-drive TDs require a rushing or passing score by the team on its own first offensive possession.\n\n")
        f.write("Source: [December 11, 2026 nflverse play-by-play archive](https://github.com/nflverse/nflverse-data-archives/releases/tag/archive-2026-12-11). All archive file checksums were verified. The original counting code and date filter were unchanged; only season inputs and archive checksums were extended.\n\n")
        f.write("## Pooled by era\n\n"+table(pooled,True)+"\n\n")
        f.write("Brackets are rough 95% Wilson intervals, treating games as independent. Repeated teams and changing conditions mean these are descriptive precision guides, not tests of rule effects. Within-era rule changes are not modeled.\n\n")
        f.write("## Every season\n\n"+table(rows)+"\n")
