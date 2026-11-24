# Shared by the diagnostic command and the isolated model worker.
script_path <- function() {
  args <- commandArgs(trailingOnly = FALSE)
  normalizePath(sub("^--file=", "", args[grepl("^--file=", args)][1]), winslash = "/", mustWork = TRUE)
}
private_library <- file.path(dirname(script_path()), "library")
if (Sys.getenv("MIXSIAR_ISOLATED_LIBRARY") != "1" && dir.exists(private_library)) .libPaths(c(private_library, .libPaths()))

require_runtime <- function() {
  for (pkg in c("jsonlite", "MixSIAR", "rjags", "coda", "R2jags")) {
    if (!suppressMessages(requireNamespace(pkg, quietly = TRUE))) {
      stop("Cannot load R package ", pkg, "; check R_LIBS_USER and run r/install.R.", call. = FALSE)
    }
  }
  if (as.character(utils::packageVersion("MixSIAR")) != "3.1.12") {
    stop("This application requires MixSIAR 3.1.12; run r/install.R and restart the service.", call. = FALSE)
  }
  if (as.character(utils::packageVersion("MixSIAR")) != "3.1.12") {
    stop("This worker is verified with MixSIAR 3.1.12; run r/install.R to install the pinned version.", call. = FALSE)
  }
  c(list(R = R.version.string, JAGS = as.character(rjags::jags.version())),
    setNames(lapply(c("MixSIAR", "rjags", "coda", "R2jags", "jsonlite"),
                    function(pkg) as.character(utils::packageVersion(pkg))),
             c("MixSIAR", "rjags", "coda", "R2jags", "jsonlite")))
}

write_json <- function(value, path) {
  jsonlite::write_json(value, path, auto_unbox = TRUE, pretty = TRUE, digits = NA, na = "null", null = "null")
}
