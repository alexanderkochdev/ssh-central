@echo off
if defined npm_execpath (
  node "%npm_execpath%" %*
) else (
  corepack pnpm %*
)
