// Inserted into the existing PowerShell reader. These functions run only on a shares request.
export const windowsShareCounters = String.raw`
function processRows {
 Get-CimInstance -Query 'SELECT Name,IDProcess,CreatingProcessID,ElapsedTime,WorkingSetPrivate,PercentProcessorTime,Timestamp_Sys100NS FROM Win32_PerfRawData_PerfProc_Process' |
 Where-Object {$_.IDProcess -gt 0}
}
function shareCounter($category,$counter) {
 try {
  $c=[Diagnostics.PerformanceCounter]::new($category,$counter,'_Total')
  [void]$c.NextValue()
  return $c
 } catch {}
}
# Read allocated size without traversing the drive or compiling a file.
function allocatedSize($path) {
 $api='Director.ShareDiskSize' -as [type]
 if(-not $api){
  $assembly=[AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('DirectorShareDisk'),[Reflection.Emit.AssemblyBuilderAccess]::Run)
  $type=$assembly.DefineDynamicModule('Disk').DefineType('Director.ShareDiskSize','Public')
  $method=$type.DefinePInvokeMethod('GetCompressedFileSizeW','kernel32.dll','Public,Static,PinvokeImpl',
   [Reflection.CallingConventions]::Standard,[uint32],[type[]]@([string],[uint32].MakeByRefType()),
   [Runtime.InteropServices.CallingConvention]::Winapi,[Runtime.InteropServices.CharSet]::Unicode)
  $method.SetImplementationFlags($method.GetMethodImplementationFlags() -bor [Reflection.MethodImplAttributes]::PreserveSig)
  $api=$type.CreateType()
 }
 [uint32]$high=0
 $low=$api::GetCompressedFileSizeW($path,[ref]$high)
 if($low -ne [uint32]::MaxValue){[double]$high*4294967296+[double]$low}
}
function windowsShares($metric) {
 $out=@{rows=@()}
 if($metric -eq 'disk'){
  $out.volume=$disk.RootDirectory.Name
  $out.total=$disk.TotalSize
  $out.used=$disk.TotalSize-$disk.AvailableFreeSpace
  $bytes=0.0
  foreach($dist in @(Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss' -ErrorAction SilentlyContinue)){
   try{
    $props=Get-ItemProperty -LiteralPath $dist.PSPath
    $base=$props.BasePath -replace '^\\\\\?\\',''
    if($base -and [IO.Path]::GetPathRoot($base) -eq $disk.RootDirectory.Name){
     $file=if($props.VhdFileName){$props.VhdFileName}else{'ext4.vhdx'}
     $path=[IO.Path]::Combine($base,$file)
     if([IO.Path]::GetPathRoot($path) -eq $disk.RootDirectory.Name){$bytes+=allocatedSize $path}
    }
   }catch{}
  }
  if($bytes -gt 0){$out.rows=@(@{name='Ubuntu';value=$bytes})}
  return $out
 }
 $before=@{}
 $counters=@()
 try {
  if($metric -eq 'memory'){
   $out.total=$total
   $vm=[Diagnostics.Process]::GetProcessesByName('vmmemWSL')
   if(-not $vm.Count){$vm=[Diagnostics.Process]::GetProcessesByName('vmmem')}
   try{if($vm.Count -eq 1){$out.ubuntu=$vm[0].WorkingSet64}}
   finally{foreach($p in $vm){$p.Dispose()}}
   $out.used=$total-[double](Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory).AvailableBytes
  }
  if($metric -eq 'cpu'){
   $utility=shareCounter 'Processor Information' '% Processor Utility'
   $performance=shareCounter 'Processor Information' '% Processor Performance'
   $logical=shareCounter 'Hyper-V Hypervisor Logical Processor' '% Total Run Time'
   $virtual=shareCounter 'Hyper-V Hypervisor Virtual Processor' '% Total Run Time'
   $fallback=shareCounter 'Processor' '% Processor Time'
   $counters=@($utility,$performance,$logical,$virtual,$fallback)
   foreach($r in @(processRows)){$before[[int]$r.IDProcess]=$r}
   Start-Sleep -Milliseconds 350
  }
  if($metric -eq 'gpu'){
   $gc=[Diagnostics.PerformanceCounterCategory]::new('GPU Engine')
   $a=$gc.ReadCategory()['Utilization Percentage']
   foreach($r in @(processRows)){$before[[int]$r.IDProcess]=$r}
   Start-Sleep -Milliseconds 350
   $b=$gc.ReadCategory()['Utilization Percentage']
   $eng=@{}
   $byEngine=@{}
   foreach($k in $b.Keys){
    if($a.Contains($k) -and $k -match '^pid_(\d+)_.*?(luid_.+)$'){
     $id=[int]$Matches[1];$e=$Matches[2]
     $v=[double][Diagnostics.CounterSampleCalculator]::ComputeCounterValue($a[$k].Sample,$b[$k].Sample)
     if($v -lt 0 -or [double]::IsNaN($v) -or [double]::IsInfinity($v)){continue}
     if(-not $byEngine.ContainsKey($e)){$byEngine[$e]=@{}}
     $eng[$e]=[double]$eng[$e]+$v
     $byEngine[$e][$id]=[double]$byEngine[$e][$id]+$v
    }
   }
   if(-not $eng.Count){return $out}
   $e=($eng.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 1).Key
   $out.used=[math]::Min(100,[math]::Round($eng[$e],1))
   $out.total=100
  }
  $rows=@(processRows)
  if($metric -eq 'cpu'){
   $factor=if($utility -and $performance){[double]$performance.NextValue()/100}else{1.0}
   $out.factor=$factor
   $out.total=100
   $out.used=if($utility){[double]$utility.NextValue()}elseif($fallback){[double]$fallback.NextValue()}
   if($logical -and $virtual -and $performance -and $factor -gt 0){
    $guestCpu=[double]$virtual.NextValue()*$factor
    if([Diagnostics.Process]::GetProcessesByName('vmmemWSL').Count -or [Diagnostics.Process]::GetProcessesByName('vmmem').Count){
     $out.ubuntu=$guestCpu
     $out.note='Ubuntu CPU is measured by Windows virtual machine counters and can include other virtual machines.'
    }
    $out.hypervisor=[double]$logical.NextValue()*$factor
   }
   if($utility -and (-not $performance -or $factor -le 0)){
    $out.note='Windows did not report how to compare program CPU use with this meter.'
    return $out
   }
   if(-not $logical -or -not $virtual){
    $out.note='Windows did not report virtual machine CPU use separately.'
   }
  }
  # Opening a program for its full name is slow: only the ones that count, and each once.
  if(-not $global:shareNames){$global:shareNames=@{}}
  $sums=@{};$pids=@{}
  $found=@(foreach($r in $rows){
   $id=[int]$r.IDProcess
   $birth=[string]$r.ElapsedTime
   $name=$r.Name -replace '#\d+$',''
   $old=$before[$id]
   $same=$old -and ([string]$old.ElapsedTime) -eq $birth
   $value=if($metric -eq 'memory'){[double]$r.WorkingSetPrivate}
   elseif($metric -eq 'gpu' -and $same){$byEngine[$e][$id]}
   elseif($metric -eq 'cpu' -and $same -and $r.Timestamp_Sys100NS -gt $old.Timestamp_Sys100NS){
    100*([double]$r.PercentProcessorTime-[double]$old.PercentProcessorTime)/
     ([double]$r.Timestamp_Sys100NS-[double]$old.Timestamp_Sys100NS)/[Environment]::ProcessorCount*$factor
   }
   if($value -gt 0){$sums[$name]=[double]$sums[$name]+$value;$pids[$name]=@($pids[$name])+$id}
   @{pid=$id;ppid=[int]$r.CreatingProcessID;birth=$birth;name=$name;value=$value;vm=($name -match '^vmmem(WSL)?$');director=($name -eq 'Director')}
  })
  foreach($name in @($sums.Keys)){
   if($sums[$name] -lt $out.total*0.005 -or $global:shareNames.ContainsKey($name) -or $name -match '^(vmmem(WSL)?|Memory Compression)$'){continue}
   $full=$name
   foreach($id in @($pids[$name] | Where-Object {$_} | Select-Object -First 3)){
    try{
     $p=[Diagnostics.Process]::GetProcessById($id)
     try{$text=$p.MainModule.FileVersionInfo.FileDescription;if($text){$full=$text;break}}finally{$p.Dispose()}
    }catch{}
   }
   $global:shareNames[$name]=$full
  }
  $out.rows=@(foreach($r in $found){if($global:shareNames.ContainsKey($r.name)){$r.name=$global:shareNames[$r.name]};$r})
  return $out
 } finally { foreach($counter in $counters){if($counter){$counter.Dispose()}} }
}
`
