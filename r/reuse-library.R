# Copy compatible project dependencies; never mutate an existing library.
args <- commandArgs(trailingOnly = TRUE)
if (length(args) != 1L) stop("Expected destination library")
destination <- normalizePath(args[1], winslash = "/", mustWork = TRUE)
series <- paste(R.version$major, strsplit(R.version$minor, ".", fixed = TRUE)[[1]][1], sep = ".")
sources <- setdiff(.libPaths(), c(destination, .Library, .Library.site))
script <- sub("^--file=", "", commandArgs(FALSE)[grepl("^--file=", commandArgs(FALSE))][1])
source(file.path(dirname(script), "dependencies.R"))
installed <- installed.packages()
needed <- unique(c(model_dependencies, "MixSIAR", unlist(tools::package_dependencies(
  c(model_dependencies, "MixSIAR"), db = installed, which = c("Depends", "Imports", "LinkingTo"), recursive = TRUE))))
for (library in sources) {
  packages <- installed.packages(lib.loc = library, fields = "Built")
  for (i in seq_len(nrow(packages))) {
    name <- packages[i, "Package"]
    if (!name %in% needed) next
    built <- packages[i, "Built"]
    same_series <- !is.na(built) && startsWith(built, paste0(series, "."))
    if (!same_series && !suppressWarnings(requireNamespace(name, quietly = TRUE))) next
    target <- file.path(destination, name)
    if (dir.exists(target)) next
    if (!file.copy(file.path(library, name), destination, recursive = TRUE)) stop("无法复用R包：", name)
    cat("Reused existing compatible package:", name, "\n")
  }
}
