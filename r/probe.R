# Base R only: safe before jsonlite or any model dependency has been installed.
args <- commandArgs(trailingOnly = TRUE)
if (length(args) && args[1] == "executable") {
  cat(normalizePath(file.path(R.home("bin"), "Rscript.exe"), winslash = "/", mustWork = TRUE))
} else if (length(args) && args[1] == "library") {
  cat(dirname(find.package("MixSIAR")))
} else {
  cat(paste(getRversion(), R.version$arch, sep = "|"))
}
