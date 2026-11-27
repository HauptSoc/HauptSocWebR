# Downloads journal/book cover images for the publications page.
#
# Most publishers (SAGE, OUP, Taylor & Francis, Wiley, Nomos) block automated
# requests with HTTP 403, so covers are fetched from sources that allow it:
# Springer's and Elsevier's image CDNs and Wikipedia infoboxes. Missing covers
# can be added by hand to images/pubs/covers/<slug>.jpg (or .png/.gif) and
# referenced in publications.yml.
#
# Run manually from the project root: source("R/fetch_pub_covers.R")

library(curl)

out_dir <- "images/pubs/covers"
dir.create(out_dir, recursive = TRUE, showWarnings = FALSE)

ua <- "HauptSocWebR/0.1 (personal academic website; https://www.andreas-haupt.com)"

wikipedia_image <- function(page) {
  url <- paste0("https://en.wikipedia.org/api/rest_v1/page/summary/", curl_escape(page))
  r <- curl_fetch_memory(url, handle = new_handle(useragent = ua))
  if (r$status_code != 200) return(NA_character_)
  j <- jsonlite::fromJSON(rawToChar(r$content))
  if (is.null(j$originalimage)) NA_character_ else sub("\\?.*$", "", j$originalimage$source)
}

springer_journal <- function(id) paste0("https://media.springernature.com/w300/springer-static/cover-hires/journal/", id)
springer_book    <- function(isbn) paste0("https://media.springernature.com/w300/springer-static/cover-hires/book/", isbn)
elsevier_journal <- function(issn) paste0("https://ars.els-cdn.com/content/image/X", gsub("-", "", issn), ".jpg")

# slug = file name used in publications.yml
sources <- list(
  asr        = function() wikipedia_image("American_Sociological_Review"),
  socpol     = function() wikipedia_image("Social_Politics"),
  socforces  = function() wikipedia_image("Social_Forces"),
  acta       = function() wikipedia_image("Acta_Sociologica"),
  kzfss      = function() springer_journal("11577"),
  rssm       = function() elsevier_journal("0276-5624"),
  handbuch   = function() springer_book("978-3-658-39759-3"),
  amsoz      = function() springer_book("978-3-658-02256-3"),
  zugang     = function() springer_book("978-3-658-11296-7"),
  undinequ   = function() springer_book("978-3-658-11663-7")
)

ext_from_type <- function(type) {
  switch(sub(";.*", "", type),
         "image/png" = "png", "image/gif" = "gif", "image/webp" = "webp", "jpg")
}

for (slug in names(sources)) {
  existing <- list.files(out_dir, pattern = paste0("^", slug, "\\."))
  if (length(existing) > 0) {
    message("skip ", slug, " (exists)")
    next
  }
  url <- tryCatch(sources[[slug]](), error = function(e) NA_character_)
  if (is.na(url)) {
    message("no source found: ", slug)
    next
  }
  r <- tryCatch(curl_fetch_memory(url, handle = new_handle(useragent = ua)), error = function(e) NULL)
  if (is.null(r) || r$status_code != 200 || !grepl("^image/", r$type)) {
    message("download failed: ", slug, " (", if (is.null(r)) "error" else r$status_code, ")")
    next
  }
  dest <- file.path(out_dir, paste0(slug, ".", ext_from_type(r$type)))
  writeBin(r$content, dest)
  message("saved ", dest)
  Sys.sleep(1)
}
