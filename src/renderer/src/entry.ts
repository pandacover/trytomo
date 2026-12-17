// Keep the companion's theme, native title bar and chat store out of the transparent window.
if (window.api?.core && new URLSearchParams(location.search).has('coreOrb')) {
  void import('./core/main')
} else {
  void import('./main')
}
