args_all <- commandArgs(trailingOnly = FALSE)
worker_path <- sub("^--file=", "", args_all[grepl("^--file=", args_all)][1])
source(file.path(dirname(worker_path), "runtime.R"))
tryCatch({
  runtime <- require_runtime()
  con <- textConnection("model { mu ~ dnorm(0, 1); y ~ dnorm(mu, 1) }")
  model <- rjags::jags.model(con, data = list(y = 1), n.chains = 2, n.adapt = 100,
                           inits = list(list(.RNG.name = "base::Wichmann-Hill", .RNG.seed = 1L),
                                        list(.RNG.name = "base::Wichmann-Hill", .RNG.seed = 2L)), quiet = TRUE)
  close(con)
  draws <- rjags::coda.samples(model, "mu", n.iter = 100, progress.bar = "none")
  stopifnot(length(draws) == 2L, all(is.finite(as.matrix(draws))))
  cat(jsonlite::toJSON(list(ok = TRUE, runtime = runtime, sampling = "passed", libraryPaths = .libPaths()),
                       auto_unbox = TRUE, pretty = TRUE), "\n")
}, error = function(e) {
  cat(conditionMessage(e), "\n", file = stderr())
  quit(status = 1L)
})
