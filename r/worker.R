# Run one basic MixSIAR model in a directory owned by one server job.
args_all <- commandArgs(trailingOnly = FALSE)
worker_path <- sub("^--file=", "", args_all[grepl("^--file=", args_all)][1])
source(file.path(dirname(worker_path), "runtime.R"))

fail <- function(...) stop(..., call. = FALSE)
require_integer <- function(value, name, lower, upper) {
  if (length(value) != 1L || !is.numeric(value) || !is.finite(value) ||
      value != floor(value) || value < lower || value > upper) fail("Invalid integer configuration: ", name)
}

read_table <- function(path, expected, kind) {
  tab <- utils::read.csv(path, colClasses = "character", check.names = FALSE,
                         fileEncoding = "UTF-8-BOM", na.strings = "", fill = FALSE)
  if (!identical(names(tab), expected) || !nrow(tab)) fail(kind, ": invalid headers or empty data.")
  if (anyNA(tab[[1]]) || any(!nzchar(trimws(tab[[1]]))) ||
      any(trimws(tab[[1]]) != tab[[1]]) || any(grepl("[[:cntrl:]]", tab[[1]])) ||
      anyDuplicated(tab[[1]])) fail(kind, ": names must be present, unique and without surrounding spaces/control characters.")
  for (col in expected[-1]) {
    values <- suppressWarnings(as.numeric(tab[[col]]))
    invalid <- !is.finite(values)
    if (startsWith(col, "SD")) invalid <- invalid | values < 0 | (kind == "sources" & values == 0)
    if (col == "n") invalid <- invalid | values < 2 | values != floor(values)
    if (any(invalid)) fail(kind, ": invalid ", col, " at worksheet row ", which(invalid)[1] + 1L)
    tab[[col]] <- values
  }
  tab
}

diagnose <- function(chains, params) {
  lapply(seq_along(params), function(i) {
    selected <- chains[, i, drop = FALSE]
    gelman <- tryCatch(suppressWarnings(coda::gelman.diag(selected, autoburnin = FALSE,
                                                         multivariate = FALSE)$psrf[1, ]),
                       error = function(e) c(NA_real_, NA_real_))
    ess <- tryCatch(unname(coda::effectiveSize(selected)[1]), error = function(e) NA_real_)
    geweke <- vapply(selected, function(chain) {
      tryCatch(unname(suppressWarnings(coda::geweke.diag(chain)$z[1])), error = function(e) NA_real_)
    }, numeric(1))
    incomplete <- any(!is.finite(c(gelman, ess, geweke)))
    status <- if (incomplete || gelman[1] > 1.05 || ess < 400) "needs_review" else if (any(abs(geweke) > 1.96)) "geweke_warning" else "passed"
    list(parameter = params[i], isContribution = startsWith(params[i], "p.global["),
         gelman = unname(gelman[1]), gelmanUpper = unname(gelman[2]), ess = ess,
         geweke = unname(as.list(geweke)), status = status)
  })
}

render_plots <- function(mix, source, discr, chains, global) {
  old <- options(device = function(...) grDevices::pdf(file = NULL, ...))
  previous_devices <- grDevices::dev.list()
  on.exit({
    for (device in setdiff(grDevices::dev.list(), previous_devices)) grDevices::dev.off(device)
    options(old)
  })
  # Plot the stable S001... IDs; source_mapping.csv carries the original names.
  # Base PDF fonts cannot reliably render every Unicode source label.
  MixSIAR::plot_data("isospace", TRUE, FALSE, mix, source, discr)
  grDevices::pdf("trace_global.pdf", width = 9, height = 7)
  coda::traceplot(chains[, global, drop = FALSE], smooth = FALSE, ask = FALSE)
  grDevices::dev.off()
}

main <- function() {
  runtime <- require_runtime()
  args <- commandArgs(trailingOnly = TRUE)
  if (length(args) != 1L) fail("Usage: Rscript --vanilla r/worker.R JOB_DIRECTORY")
  job_dir <- normalizePath(args[1], winslash = "/", mustWork = TRUE)
  setwd(job_dir)
  if (file.exists("result.json")) fail("This job already has a result; use a new isolated directory.")
  started <- Sys.time()
  cfg <- jsonlite::read_json("config.json", simplifyVector = TRUE)
  iso <- cfg$isotopes
  if (!is.character(iso) || length(iso) < 1L || length(iso) > 4L || anyDuplicated(iso) ||
      any(!grepl("^d[A-Za-z0-9]+$", iso))) fail("Invalid isotope names; expected 1-4 unique d-prefixed names.")
  mcmc <- cfg$mcmc
  require_integer(cfg$seed, "seed", 1, .Machine$integer.max)
  require_integer(mcmc$chainLength, "chainLength", 100, 300000)
  require_integer(mcmc$burn, "burn", 0, mcmc$chainLength - 1)
  require_integer(mcmc$thin, "thin", 1, 1000)
  require_integer(mcmc$chains, "chains", 2, 4)
  if (floor((mcmc$chainLength - mcmc$burn) / mcmc$thin) < 10) fail("Need at least 10 retained samples per chain.")
  mu <- paste0("Mean", iso)
  sd <- paste0("SD", iso)
  moments <- as.vector(rbind(mu, sd))
  mixture <- read_table("mixture.csv", c("Sample", iso), "mixture")
  sources <- read_table("source.csv", c("Source", moments, "n"), "sources")
  discr <- read_table("discrimination.csv", c("Source", moments), "discrimination")
  if (nrow(mixture) > 2000L) fail("Need 1-2000 mixture observations.")
  if (nrow(sources) < 2L || nrow(sources) > 20L) fail("Need 2-20 sources.")
  if (!setequal(sources$Source, discr$Source)) fail("Discrimination source names/count must match sources exactly.")

  # MixSIAR's CSV loader infers label types and sorts them. Stable internal IDs
  # preserve numeric-looking/Unicode labels and map every posterior back exactly.
  mapping <- data.frame(internal = sprintf("S%03d", seq_len(nrow(sources))), source = sources$Source)
  sources$Source <- mapping$internal
  discr$Source <- mapping$internal[match(discr$Source, mapping$source)]
  utils::write.csv(mapping, "source_mapping.csv", row.names = FALSE, fileEncoding = "UTF-8")
  utils::write.csv(mixture[iso], "model_mixture.csv", row.names = FALSE)
  utils::write.csv(sources, "model_source.csv", row.names = FALSE)
  utils::write.csv(discr, "model_discrimination.csv", row.names = FALSE)
  mix <- MixSIAR::load_mix_data("model_mixture.csv", iso_names = iso, factors = NULL,
                               fac_random = NULL, fac_nested = NULL, cont_effects = NULL)
  src <- MixSIAR::load_source_data("model_source.csv", source_factors = NULL, conc_dep = FALSE,
                                  data_type = "means", mix = mix)
  discrimination <- MixSIAR::load_discr_data("model_discrimination.csv", mix)
  residual <- nrow(mixture) > 1L
  MixSIAR::write_JAGS_model("model.jags", resid_err = residual, process_err = TRUE, mix = mix, source = src)
  alpha <- rep(1, src$n.sources)
  run <- as.list(mcmc[c("chainLength", "burn", "thin", "chains")])
  run$calcDIC <- TRUE
  effective_burn <- max(run$burn, run$chainLength / 2)
  parameters <- list(isotopes = as.list(iso), seed = cfg$seed, mcmc = run,
                     effectiveBurn = effective_burn, adaptationIterations = 100,
                     error = if (residual) "residual_process" else "process",
                     sourceDataType = "means", concentrationDependence = FALSE,
                     factors = list(), covariates = list(), prior = list(type = "Dirichlet", alpha = as.list(alpha)),
                     rng = "R set.seed / R2jags chain seeds / base::Wichmann-Hill", unit = "proportion (0-1)",
                     sourceOrder = as.list(mapping$source[match(src$source_names, mapping$internal)]))
  write_json(parameters, "run_parameters.json")
  writeLines(capture.output(utils::sessionInfo()), "sessionInfo.txt")
  set.seed(as.integer(cfg$seed))
  writeLines("RUNNING MixSIAR/JAGS sampling", stdout())
  fit <- MixSIAR::run_model(run, mix = mix, source = src, discr = discrimination,
                            model_filename = "model.jags", alpha.prior = alpha)
  saveRDS(list(fit = fit, mix = mix, source = src, discrimination = discrimination,
               mapping = mapping, parameters = parameters, runtime = runtime), "fit.rds")
  sims <- fit$BUGSoutput$sims.array
  params <- dimnames(sims)[[3]]
  chains <- coda::mcmc.list(lapply(seq_len(dim(sims)[2]), function(i) {
    coda::mcmc(matrix(sims[, i, ], ncol = length(params), dimnames = list(NULL, params)),
                start = run$burn + run$thin, thin = run$thin)
  }))
  samples <- as.matrix(chains)
  indexes <- grep("^p\\.global\\[[0-9]+\\]$", params)
  if (length(indexes) != nrow(sources)) fail("Unexpected posterior parameter names; inspect fit.rds.")
  plot_warning <- tryCatch({
    render_plots(mix, src, discrimination, chains, indexes)
    character()
  }, error = function(e) paste0("辅助绘图失败，仍须人工检查同位素空间及链轨迹：", conditionMessage(e)))
  summaries <- lapply(indexes, function(i) {
    source_index <- as.integer(sub("^p\\.global\\[([0-9]+)\\]$", "\\1", params[i]))
    x <- samples[, i]
    quantiles <- stats::quantile(x, c(.025, .5, .975))
    list(source = mapping$source[match(src$source_names[source_index], mapping$internal)],
         parameter = params[i], mean = mean(x), median = unname(quantiles[2]), sd = stats::sd(x),
         q025 = unname(quantiles[1]), q975 = unname(quantiles[3]))
  })
  diagnostics <- diagnose(chains, params)
  utils::write.csv(do.call(rbind, lapply(summaries, as.data.frame)), "posterior_summary.csv", row.names = FALSE, fileEncoding = "UTF-8")
  diagnostic_csv <- lapply(diagnostics, function(row) {
    row$geweke <- paste(unlist(row$geweke), collapse = ";")
    as.data.frame(row)
  })
  utils::write.csv(do.call(rbind, diagnostic_csv), "diagnostics.csv", row.names = FALSE)
  failed <- vapply(diagnostics, function(x) x$status == "needs_review", logical(1))
  geweke <- vapply(diagnostics, function(x) x$status == "geweke_warning", logical(1))
  retained <- dim(sims)[1]
  warnings <- plot_warning
  if (any(failed)) warnings <- c(warnings, "部分监测参数的 Gelman-Rubin > 1.05、ESS < 400 或诊断非有限值，需增加采样并检查模型。")
  if (any(geweke)) warnings <- c(warnings, "部分 Geweke |z| > 1.96；需检查链轨迹，考虑多重比较下约5%的偶然超限。")
  if (retained < 1000L) warnings <- c(warnings, "每链保留少于1000次抽样，仅适合流程检查，不能据此认定收敛。")
  if (src$n.sources > length(iso) + 1L) warnings <- c(warnings, "来源数多于同位素数+1，贡献比例可能弱可辨识；收敛不能证明来源可区分。")
  if (effective_burn != run$burn) warnings <- c(warnings, "R2jags 实际预热为 max(burn, chainLength/2)，详见 effectiveBurn。")
  convergence <- list(status = if (length(warnings)) "needs_review" else "passed",
                       warnings = as.list(warnings), failedParameters = sum(failed), gewekeWarningParameters = sum(geweke),
                       monitoredParameters = length(params), retainedPerChain = retained,
                       thresholds = list(gelmanMax = 1.05, essMin = 400, gewekeAbsMax = 1.96,
                                         minimumRetainedPerChain = 1000),
                       note = "经典 Gelman-Rubin（不是 rank-normalized R-hat）；ESS 为 coda effectiveSize。所有监测参数都参与检查，判据仅为筛查。")
  ended <- Sys.time()
  result <- list(summary = summaries, diagnostics = diagnostics, convergence = convergence,
                 parameters = parameters, runtime = runtime, sampleCount = nrow(samples),
                 sourceOrder = parameters$sourceOrder, elapsedSeconds = as.numeric(difftime(ended, started, units = "secs")),
                 startedAt = format(started, "%Y-%m-%dT%H:%M:%OSZ", tz = "UTC"),
                 completedAt = format(ended, "%Y-%m-%dT%H:%M:%OSZ", tz = "UTC"))
  write_json(result, "result.json.tmp")
  if (!file.rename("result.json.tmp", "result.json")) fail("Cannot atomically publish model result.")
  cat("SUCCESS: result.json\n")
}

tryCatch(main(), error = function(e) {
  cat("MixSIAR worker failed: ", conditionMessage(e), "\n", sep = "", file = stderr())
  quit(status = 1L)
})
