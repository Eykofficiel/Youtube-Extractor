@echo off
rem Youtube Extractor CLI : yt-extract transcript|playlist|download <url> [options]   (necessite Deno ; --help pour l'aide)
deno run --allow-net --allow-read --allow-write --allow-run --allow-env "%~dp0yt-extract.ts" %*
