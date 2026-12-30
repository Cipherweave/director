import { windowsShareCounters } from './windows-shares'
import type { Usage } from '../../shared/agent-map/resources'

export function usage(free: number, total: number) {
  return Number.isFinite(free) && Number.isFinite(total) && free >= 0 && free <= total && total > 0
    ? { free, total }
    : undefined
}
/**
 * One long lived PowerShell that answers a line on stdin with one JSON reading.
 * CPU is the counter Task Manager shows ("% Processor Utility" of all processors) and GPU the
 * busiest adapter (per adapter: the busiest engine, each engine summed over every process).
 * Both are averaged from the previous reading to this one, as Task Manager averages its interval.
 * NVIDIA's own tool (the temperature) is started in here, on a thread of its own: Windows can take
 * seconds to start a program, and neither the app's window nor the other meters wait for it. Only
 * from its own places, never from a folder that happens to be the present one.
 */
export const windowsCounters = `
$ErrorActionPreference='Stop'
$total=[double](Get-CimInstance Win32_OperatingSystem).TotalVisibleMemorySize * 1024
$disk=[IO.DriveInfo]::new('C')
$pc=$null;$gc=$null;$last=$null;$cc=$null
try{$cc=New-Object Diagnostics.PerformanceCounter('Memory','Compressed Page Size')}catch{}
try{$pc=New-Object Diagnostics.PerformanceCounter('Processor Information','% Processor Utility','_Total');[void]$pc.NextValue()}catch{$pc=$null}
try{$gc=New-Object Diagnostics.PerformanceCounterCategory('GPU Engine');$last=$gc.ReadCategory()['Utilization Percentage']}catch{$gc=$null}
$nv=[hashtable]::Synchronized(@{ask=$false;rows=$null;at=[DateTime]::MinValue})
$side=[powershell]::Create()
[void]$side.AddScript({param($nv)
 while($true){
  if(-not $nv.ask){Start-Sleep -Milliseconds 200;continue}
  $nv.ask=$false
  try{
   $exe=([Environment]::SystemDirectory+'\\nvidia-smi.exe'),($env:ProgramFiles+'\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe')|Where-Object{[IO.File]::Exists($_)}|Select-Object -First 1
   if(-not $exe){throw 'not here'}
   $i=New-Object Diagnostics.ProcessStartInfo $exe,'--query-gpu=utilization.gpu,temperature.gpu --format=csv,noheader,nounits'
   $i.WorkingDirectory=[Environment]::SystemDirectory;$i.UseShellExecute=$false;$i.CreateNoWindow=$true;$i.RedirectStandardOutput=$true
   $p=[Diagnostics.Process]::Start($i)
   $read=$p.StandardOutput.ReadToEndAsync()
   if(-not $p.WaitForExit(20000)){$p.Kill();throw 'too slow'}
   $text=$read.Result
   if($p.ExitCode -ne 0){throw 'no answer'}
   $nv.rows=$text;$nv.at=[DateTime]::UtcNow
  }catch{$nv.rows=$null;Start-Sleep -Seconds 60}
 }
}).AddArgument($nv)
[void]$side.BeginInvoke()
if($pc -or $gc){Start-Sleep -Milliseconds 1000}
$sharesWorker=$null;$shareWork=$null
$sharesScript=@'
param($requestId,$metric,$total)
$ErrorActionPreference='Stop'
$disk=[IO.DriveInfo]::new('C')
${windowsShareCounters}
$reading=$null
try{$reading=windowsShares $metric}catch{}
[Console]::WriteLine((@{request=$requestId;reading=$reading}|ConvertTo-Json -Depth 5 -Compress))
'@
while ($null -ne ($request=[Console]::ReadLine())) {
 if($request -match '^shares (\\d+) (memory|cpu|gpu|disk)$'){
  $requestId=[int]$Matches[1];$metric=$Matches[2]
  if($shareWork -and -not $shareWork.IsCompleted){
   [Console]::WriteLine((@{request=$requestId;reading=$null}|ConvertTo-Json -Compress))
   continue
  }
  try {
   if(-not $sharesWorker){$sharesWorker=[powershell]::Create()}
   if($shareWork){[void]$sharesWorker.EndInvoke($shareWork)}
   $sharesWorker.Commands.Clear()
   [void]$sharesWorker.AddScript($sharesScript).AddArgument($requestId).AddArgument($metric).AddArgument($total)
   $shareWork=$sharesWorker.BeginInvoke()
  } catch {
   [Console]::WriteLine((@{request=$requestId;reading=$null}|ConvertTo-Json -Compress))
  }
  continue
 }
 try {
 $nv.ask=$true
 $mem=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
 $free=[double]$mem.AvailableBytes
 $compressed=$mem.CompressedPageSize
 if($null -eq $compressed -and $cc){try{$compressed=$cc.RawValue}catch{$cc=$null}}
 $standby=[double]$mem.StandbyCacheCoreBytes+[double]$mem.StandbyCacheNormalPriorityBytes+[double]$mem.StandbyCacheReserveBytes
 $zero=[double]$mem.FreeAndZeroPageListBytes
 $ubuntu=$null
 try{
  $vm=[Diagnostics.Process]::GetProcessesByName('vmmemWSL')
  if(-not $vm.Count){$vm=[Diagnostics.Process]::GetProcessesByName('vmmem')}
  if($vm.Count -eq 1){$ubuntu=$vm[0].WorkingSet64}
  foreach($p in $vm){$p.Dispose()}
 }catch{}
 $cpu=$null
 if($pc){try{$cpu=[double]$pc.NextValue()}catch{}}
 if($null -eq $cpu){$cpu=(Get-CimInstance Win32_PerfFormattedData_Counters_ProcessorInformation -Filter "Name='_Total'").PercentProcessorUtility}
 if($null -eq $cpu){$cpu=(Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'").PercentProcessorTime}
 $gpu=$null;$gpus=$null
 if($gc){try{
  $now=$gc.ReadCategory()['Utilization Percentage']
  $eng=@{}
  if($now -and $last){foreach($k in $now.Keys){
   if($last.Contains($k) -and $k -match 'luid_(0x[0-9a-f]+_0x[0-9a-f]+)_phys_(\\d+)_eng_(\\d+)_engtype_(.+)$'){
    $e=$Matches[1]+'_'+$Matches[2]+'|'+$Matches[3]+'|'+$Matches[4]
    $v=[double][Diagnostics.CounterSampleCalculator]::ComputeCounterValue($last[$k].Sample,$now[$k].Sample)
    if($v -gt 0){$eng[$e]=[double]$eng[$e]+$v}elseif(-not $eng.ContainsKey($e)){$eng[$e]=0.0}
   }
  }}
  $last=$now
  $best=@{}
  foreach($e in $eng.Keys){$a=$e.Split('|')[0];if(-not $best.ContainsKey($a) -or $eng[$e] -gt $best[$a]){$best[$a]=$eng[$e]}}
  if($best.Count){$gpus=@($best.Values|Sort-Object -Descending|ForEach-Object{[math]::Min(100,[math]::Round($_,1))});$gpu=$gpus[0]}
 }catch{}}
 $nvidia=if(([DateTime]::UtcNow-$nv.at).TotalSeconds -lt 30){$nv.rows}else{$null}
 $rate=$null
 try {
   $io=Get-CimInstance Win32_PerfFormattedData_PerfDisk_LogicalDisk -Filter "Name='C:'"
   if ($null -ne $io.DiskReadBytesPersec -and $null -ne $io.DiskWriteBytesPersec) {
     $rate=([double]$io.DiskReadBytesPersec+[double]$io.DiskWriteBytesPersec)/1000000
   }
 } catch {}
 [Console]::WriteLine((@{ubuntu=$ubuntu;compressed=$compressed;diskMBps=$rate;standby=$standby;zero=$zero;free=$free;total=$total;cpu=$cpu;gpu=$gpu;gpus=$gpus;nvidia=$nvidia;diskFree=$disk.AvailableFreeSpace;diskTotal=$disk.TotalSize}|ConvertTo-Json -Compress))
 }catch{[Console]::WriteLine('{}')}
}`
export type Win = {
  ram?: Usage
  /** What Ubuntu takes of Windows' memory now, unused by Ubuntu or not. */
  ubuntu?: number
  compressed?: number
  standby?: number
  zero?: number
  disk?: Usage
  diskMBps?: number
  cpu?: number
  gpu?: number
  gpus?: number[]
  gpuTemperature?: number
}
const share = (v: unknown) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : undefined
/** The busiest card in the lines of nvidia-smi: load, temperature. */
export function nvidiaReading(text: string) {
  const row = text
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => line.split(',').map(Number))
    .filter(([load]) => Number.isFinite(load))
    .sort(([a], [b]) => b - a)[0]
  return row && { gpu: row[0], gpuTemperature: Number.isFinite(row[1]) ? row[1] : undefined }
}
/** One line of the Windows reader, as the readings the app shows. */
export function windowsReading(line: string): Win {
  const x = JSON.parse(line)
  const gpus = (Array.isArray(x.gpus) ? x.gpus : x.gpus == null ? [] : [x.gpus])
    .map(share)
    .filter((v: number | undefined): v is number => v != null)
  const nvidia = typeof x.nvidia === 'string' ? nvidiaReading(x.nvidia) : undefined
  return {
    compressed: Number.isSafeInteger(x.compressed) && x.compressed >= 0 ? x.compressed : undefined,
    ubuntu: Number.isSafeInteger(x.ubuntu) && x.ubuntu > 0 ? x.ubuntu : undefined,
    ram: x.free > 0 ? usage(x.free, x.total) : undefined,
    standby: x.standby,
    zero: x.zero,
    disk: usage(x.diskFree, x.diskTotal),
    diskMBps: Number.isFinite(x.diskMBps) && x.diskMBps >= 0 ? x.diskMBps : undefined,
    cpu: share(x.cpu),
    gpu: share(x.gpu) ?? nvidia?.gpu,
    gpus: gpus.length ? gpus : undefined,
    gpuTemperature: nvidia?.gpuTemperature
  }
}
