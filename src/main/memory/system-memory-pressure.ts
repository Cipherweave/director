type MemoryInfo = Partial<
  Record<'total' | 'free' | 'available' | 'fileBacked' | 'swapTotal' | 'swapFree', number>
>

function finiteNonNegative(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/** Available physical memory in KiB, computed the way Chromium's pressure evaluators do. */
function availablePhysicalKB(platform: NodeJS.Platform, info: MemoryInfo): number | null {
  const kb =
    platform === 'darwin'
      ? (info.free ?? Number.NaN) + (info.fileBacked ?? Number.NaN)
      : platform === 'linux'
        ? (info.available ?? Number.NaN)
        : (info.free ?? Number.NaN)
  return finiteNonNegative(kb)
}

// Windows swapTotal/swapFree are MEMORYSTATUSEX ullTotalPageFile/ullAvailPageFile (commit limit and remaining headroom).
function windowsCommitHeadroomKB(info: MemoryInfo): number | null {
  const swapTotal = finiteNonNegative(info.swapTotal)
  const swapFree = finiteNonNegative(info.swapFree)
  if (swapTotal === null || swapTotal <= 0 || swapFree === null || swapFree > swapTotal) {
    return null
  }
  return swapFree
}

/** What is left for programs: on Windows also what its memory file still allows. */
export function availableMemoryKB(platform: NodeJS.Platform, info: MemoryInfo): number | null {
  const physicalKB = availablePhysicalKB(platform, info)
  if (platform !== 'win32') {
    return physicalKB
  }
  const commitKB = windowsCommitHeadroomKB(info)
  if (physicalKB === null) {
    return commitKB
  }
  // Windows OOMs when virtual commit nears the limit even with gigabytes of free physical RAM.
  return commitKB === null ? physicalKB : Math.min(physicalKB, commitKB)
}
