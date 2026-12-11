# Preview image of the post: commits as a GitHub-style contribution calendar.
invisible(Sys.setlocale("LC_TIME", "C"))
library(ggplot2)
library(data.table)

# Daily counts of non-merge commits by mrcaseb and guga31bb in all nflverse
# repositories (GitHub commit search), saved in _commits.csv.
# Run from the project root:
#   Rscript posts/2026-12-11-nflverse-news/_commit_calendar.R
post <- "posts/2026-12-11-nflverse-news"
out <- file.path(post, "commits.png")
from <- as.Date("2026-10-10")
to <- as.Date("2026-12-11")
counts <- fread(file.path(post, "_commits.csv"))
counts[, date := as.Date(date)]

# One tile per day of the window; weeks start on Sunday like on GitHub.
days <- data.table(date = seq(from, to, by = "day"))
days <- counts[, .(date, N = commits)][days, on = "date"]
days[is.na(N), N := 0L]
first_sunday <- from - as.integer(format(from, "%w"))
days[, col := as.integer(date - first_sunday) %/% 7L]
days[, row := as.integer(format(date, "%w"))] # 0 = Sunday, top row

# GitHub's levels: no commits, then quartiles of the days with commits.
q <- quantile(days[N > 0, N], c(0.25, 0.5, 0.75))
days[, level := fifelse(N == 0, 0L, 1L + findInterval(N, q, left.open = TRUE))]
pal <- c("#212830", "#0e4429", "#006d32", "#26a641", "#39d353")

# GitHub dark colors
bg <- "#0d1117"
txt <- "#e6edf3"
muted <- "#9198a1"

gap <- 0.2
size <- 1 - gap
tile <- function(x, y) {
  # rounded square as a polygon, x/y are the centers
  r <- 0.14
  t <- seq(0, pi / 2, length.out = 6)
  h <- size / 2 - r
  corner <- function(cx, cy, a) data.table(x = cx + r * cos(t + a), y = cy + r * sin(t + a))
  rbind(corner(h, h, 0), corner(-h, h, pi / 2), corner(-h, -h, pi), corner(h, -h, 3 * pi / 2))[
    , `:=`(x = x + ..x, y = y + ..y)
  ][]
}
make_tiles <- function(d) {
  rbindlist(lapply(seq_len(nrow(d)), function(i) {
    p <- tile(d$x[i], d$y[i])
    p[, `:=`(id = i, level = d$level[i])]
  }))
}

days[, `:=`(x = col, y = -row)]
tiles <- make_tiles(days)

# Month labels above the first column that starts in a month
months <- days[, .(col = min(col)), by = .(m = format(date, "%b"))]
months[, col := fifelse(m == format(from, "%b"), 0L, col)]
weekdays <- data.table(label = c("Mon", "Wed", "Fri"), y = -c(1, 3, 5))

# Legend: Less [] [] [] [] [] More, under the right end of the grid
ncol <- max(days$col)
leg <- data.table(x = ncol - 4:0 - 1.6, y = -7.4, level = 0:4)
leg_tiles <- make_tiles(leg)

title_x <- -9.6
p <- ggplot() +
  geom_polygon(
    data = tiles, aes(x, y, group = id, fill = factor(level, levels = 0:4))
  ) +
  geom_polygon(
    data = leg_tiles, aes(x, y, group = id, fill = factor(level, levels = 0:4))
  ) +
  scale_fill_manual(values = setNames(pal, 0:4), guide = "none") +
  annotate("text", x = months$col - 0.4, y = 1.05, label = months$m,
    hjust = 0, colour = txt, size = 5.2) +
  annotate("text", x = -0.75, y = weekdays$y, label = weekdays$label,
    hjust = 1, colour = muted, size = 4.2) +
  annotate("text", x = min(leg$x) - 0.65, y = -7.4, label = "Less",
    hjust = 1, colour = muted, size = 4.2) +
  annotate("text", x = max(leg$x) + 0.65, y = -7.4, label = "More",
    hjust = 0, colour = muted, size = 4.2) +
  annotate("text", x = title_x, y = 0.9, label = sprintf("%d commits", sum(counts$commits)),
    hjust = 0, vjust = 1, colour = txt, size = 13, fontface = "bold") +
  annotate("text", x = title_x, y = -1.0,
    label = "to nflverse repositories\nby Sebastian Carl\nand Ben Baldwin",
    hjust = 0, vjust = 1, colour = txt, size = 6.4, lineheight = 1.05) +
  annotate("text", x = title_x, y = -4.7,
    label = "Oct 10 to Dec 11, 2026",
    hjust = 0, vjust = 1, colour = muted, size = 5) +
  coord_fixed(xlim = c(title_x - 0.4, ncol + 0.7), ylim = c(-8, 1.6), expand = FALSE) +
  theme_void() +
  theme(plot.background = element_rect(fill = bg, colour = NA),
    plot.margin = margin(18, 24, 18, 24))

ratio <- (ncol + 0.7 - (title_x - 0.4)) / (1.6 + 8)
h <- 4.2
ggsave(out, p, width = h * ratio, height = h, dpi = 300, device = ragg::agg_png)
