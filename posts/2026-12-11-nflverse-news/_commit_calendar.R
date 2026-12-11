# Preview images of the post: commits as a GitHub-style contribution calendar.
#
# - commits.svg: home page card. Light by default, dark with
#   prefers-color-scheme: dark. The content sits in a centered block of about
#   0.8:1 on a 3.5:1 canvas, so the card's `object-fit: cover` (180px high, 0.9:1
#   to 2.8:1 wide depending on the screen) never crops it.
# - commits.png: social media preview (og:image), the dark variant at 1.91:1.
#
# Daily counts of non-merge commits by mrcaseb and guga31bb in all nflverse
# repositories (GitHub commit search) are in _commits.csv.
# To refresh it before publishing (and move `to` below to the new end date):
#   for u in mrcaseb guga31bb; do gh search commits --owner nflverse --author $u \
#     --author-date ">=2026-10-10" --limit 1000 --json commit; done |
#     jq -r ".[] | select(.commit.message | startswith(\"Merge\") | not) |
#       .commit.author.date[:10]" | sort | uniq -c |
#     awk 'BEGIN{print "date,commits"} {print $2","$1}' > _commits.csv
# Run from the project root:
#   Rscript posts/2026-12-11-nflverse-news/_commit_calendar.R

invisible(Sys.setlocale("LC_TIME", "C"))
post <- "posts/2026-12-11-nflverse-news"
from <- as.Date("2026-10-10")
to <- as.Date("2026-12-11")

counts <- utils::read.csv(file.path(post, "_commits.csv"))
counts$date <- as.Date(counts$date)
days <- data.frame(date = seq(from, to, by = "day"))
days$n <- counts$commits[match(days$date, counts$date)]
days$n[is.na(days$n)] <- 0L

# Weeks start on Sunday like on GitHub; row 0 is Sunday.
first_sunday <- from - as.integer(format(from, "%w"))
days$col <- as.integer(days$date - first_sunday) %/% 7L
days$row <- as.integer(format(days$date, "%w"))

# GitHub's levels: no commits, then quartiles of the days with commits.
q <- stats::quantile(days$n[days$n > 0], c(0.25, 0.5, 0.75))
days$level <- ifelse(days$n == 0, 0L, 1L + findInterval(days$n, q, left.open = TRUE))

# Colors of GitHub's contribution graph; backgrounds match the site's cards.
theme <- list(
  light = c(bg = "#ffffff", text = "#1f2328", muted = "#59636e",
    l0 = "#ebedf0", l1 = "#9be9a8", l2 = "#40c463", l3 = "#30a14e", l4 = "#216e39"),
  dark = c(bg = "#161b22", text = "#e6edf3", muted = "#9198a1",
    l0 = "#262c36", l1 = "#0e4429", l2 = "#006d32", l3 = "#26a641", l4 = "#39d353")
)
css_vars <- function(t) {
  paste(sprintf("--%s:%s;", names(t), t), collapse = "")
}

calendar_svg <- function(width, height, mode = c("auto", "dark")) {
  mode <- match.arg(mode)
  # Rounded down to the hundred below, e.g. ">600 commits" for 610
  shown <- (sum(days$n) - 1L) %/% 100L * 100L
  pitch <- 36
  tile <- 30
  ncol <- max(days$col) + 1L
  grid_w <- ncol * pitch - (pitch - tile)
  label_w <- 44
  block_w <- label_w + grid_w
  block_h <- 400
  x0 <- (width - block_w) / 2
  y0 <- (height - block_h) / 2
  gx <- x0 + label_w
  gy <- y0 + 118

  el <- character()
  add <- function(...) el <<- c(el, sprintf(...))

  add('<text x="%.1f" y="%.1f" class="t" font-size="46" font-weight="700">&gt;%d commits</text>',
    x0, y0 + 42, shown)
  add('<text x="%.1f" y="%.1f" class="m" font-size="18">to nflverse, Oct 10 to Dec 11, 2026</text>',
    x0, y0 + 74)

  months <- tapply(days$col, format(days$date, "%b"), min)
  months <- months[order(months)]
  for (m in names(months)) {
    add('<text x="%.1f" y="%.1f" class="t" font-size="16">%s</text>',
      gx + months[[m]] * pitch, gy - 10, m)
  }
  for (r in c(1, 3, 5)) {
    add('<text x="%.1f" y="%.1f" class="m" font-size="14" text-anchor="end">%s</text>',
      gx - 8, gy + r * pitch + tile / 2 + 5, c("Mon", "Wed", "Fri")[(r + 1) / 2])
  }
  for (i in seq_len(nrow(days))) {
    add('<rect x="%.1f" y="%.1f" width="%d" height="%d" rx="5" class="l%d"/>',
      gx + days$col[i] * pitch, gy + days$row[i] * pitch, tile, tile, days$level[i])
  }
  ly <- gy + 7 * pitch + 6
  lt <- 20
  lx <- gx + grid_w - 5 * (lt + 4) + 4 - 40
  add('<text x="%.1f" y="%.1f" class="m" font-size="14" text-anchor="end">Less</text>',
    lx - 6, ly + 15)
  for (k in 0:4) {
    add('<rect x="%.1f" y="%.1f" width="%d" height="%d" rx="4" class="l%d"/>',
      lx + k * (lt + 4), ly, lt, lt, k)
  }
  add('<text x="%.1f" y="%.1f" class="m" font-size="14">More</text>',
    lx + 5 * (lt + 4) + 2, ly + 15)

  vars <- if (mode == "dark") {
    sprintf("svg{%s}", css_vars(theme$dark))
  } else {
    sprintf("svg{%s}@media (prefers-color-scheme: dark){svg{%s}}",
      css_vars(theme$light), css_vars(theme$dark))
  }
  style <- paste0(
    vars,
    "text{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Helvetica Neue',Helvetica,Arial,sans-serif}",
    ".t{fill:var(--text)}.m{fill:var(--muted)}.bg{fill:var(--bg)}",
    paste(sprintf(".l%d{fill:var(--l%d)}", 0:4, 0:4), collapse = "")
  )
  paste0(
    sprintf('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" width="%d" height="%d" role="img" aria-label="Calendar of more than %d commits to nflverse repositories by day, October 10 to December 11, 2026">',
      width, height, width, height, shown),
    "<style>", style, "</style>",
    sprintf('<rect class="bg" width="%d" height="%d"/>', width, height),
    paste(el, collapse = ""),
    "</svg>\n"
  )
}

height <- 520
writeLines(calendar_svg(round(height * 3.5), height, "auto"), file.path(post, "commits.svg"), sep = "")

# rsvg doesn't support CSS variables, so resolve them for the png.
og <- calendar_svg(round(height * 1.91), height, "dark")
for (nm in names(theme$dark)) {
  og <- gsub(sprintf("var(--%s)", nm), theme$dark[[nm]], og, fixed = TRUE)
}
rsvg::rsvg_png(charToRaw(og), file.path(post, "commits.png"), width = round(height * 1.91) * 2)
