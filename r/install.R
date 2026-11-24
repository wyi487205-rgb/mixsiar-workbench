# Run after installing R and system JAGS. All packages stay in r/library.
args <- commandArgs(trailingOnly = FALSE)
script <- sub("^--file=", "", args[grepl("^--file=", args)][1])
destination <- commandArgs(trailingOnly = TRUE)
if (length(destination) > 1L) stop("Usage: Rscript --vanilla r/install.R [LIBRARY_DIRECTORY]")
lib <- if (length(destination)) destination[1] else file.path(dirname(normalizePath(script, winslash = "/")), "library")
dir.create(lib, recursive = TRUE, showWarnings = FALSE)
.libPaths(c(lib, .libPaths()))
repos <- "https://cloud.r-project.org"
options(timeout = max(600, getOption("timeout", 60)))
source(file.path(dirname(script), "dependencies.R"))
dependencies <- model_dependencies
package_type <- if (.Platform$OS.type == "windows") "binary" else "source"
available <- utils::available.packages(repos = repos, type = package_type)
if (!nrow(available)) stop("无法读取CRAN包列表，请检查网络后重新运行安装向导。", call. = FALSE)
# Include transitive dependencies: an installed-but-unloadable direct dependency can
# otherwise hide a missing package (for example stringi behind stringr/reshape2).
dependencies <- unique(c(dependencies, unlist(tools::package_dependencies(dependencies,
  db = available, which = c("Depends", "Imports", "LinkingTo"), recursive = TRUE))))
dependencies <- setdiff(dependencies, "R")
for (attempt in 1:3) {
  missing <- dependencies[!vapply(dependencies, requireNamespace, logical(1), quietly = TRUE)]
  if (!length(missing)) break
  utils::install.packages(missing, lib = lib, repos = repos,
                         type = package_type)
}
installed_mixsiar <- tryCatch(as.character(utils::packageVersion("MixSIAR")), error = function(e) NA_character_)
if (is.na(installed_mixsiar) || installed_mixsiar != "3.1.12") {
  # CRAN archive URLs are necessary when the current CRAN release has moved.
  tarball <- tempfile(fileext = ".tar.gz")
  downloaded <- FALSE
  for (base in c("src/contrib", "src/contrib/Archive/MixSIAR")) {
    url <- paste0(repos, "/", base, "/MixSIAR_3.1.12.tar.gz")
    downloaded <- tryCatch({ utils::download.file(url, tarball, mode = "wb"); TRUE }, error = function(e) FALSE)
    if (downloaded) break
  }
  if (!downloaded) stop("Cannot download the pinned MixSIAR 3.1.12 source from CRAN.", call. = FALSE)
  utils::install.packages(tarball, lib = lib, repos = NULL, type = "source")
}
for (pkg in c(dependencies, "MixSIAR")) {
  if (!requireNamespace(pkg, quietly = TRUE)) stop("Package installation incomplete: ", pkg, call. = FALSE)
}
if (as.character(utils::packageVersion("MixSIAR")) != "3.1.12") stop("Expected MixSIAR 3.1.12; restart R and check r/library.")
cat("Installed runtime dependencies. Run Rscript --vanilla r/doctor.R to verify actual JAGS sampling.\n")
