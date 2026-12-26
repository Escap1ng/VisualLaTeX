# Optional self-contained Windows TeX Live, with XeLaTeX and CJK support.
# No tlmgr, path registration, registry changes or machine-wide installation.
[CmdletBinding()]
param([string]$Downloads = '')

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if (-not [Environment]::Is64BitOperatingSystem) { throw '64-bit Windows required.' }
$tools = Join-Path (Split-Path -Parent $PSScriptRoot) '.tools'
if (!$Downloads) { $Downloads = Join-Path $tools 'downloads' }
foreach ($dir in @($tools, $Downloads)) {
    if ((Test-Path -LiteralPath $dir) -and ((Get-Item -LiteralPath $dir).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Select an ordinary directory: $dir"
    }
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
}
$tex = Join-Path $tools 'TinyTeX'
$dist = Join-Path $tex 'texmf-dist'
$bin = Join-Path $tex 'bin\windows'
$engine = Join-Path $bin 'xelatex.exe'
if ((Test-Path -LiteralPath $tex) -and ((Get-Item -LiteralPath $tex).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw "The TinyTeX directory may not be a junction: $tex"
}
function Get-PortableArchive([string]$Name, [string[]]$Urls, [string]$Algo, [string]$Digest) {
    $file = Join-Path $Downloads $Name
    if (Test-Path -LiteralPath $file) {
        if ((Get-FileHash -Algorithm $Algo -LiteralPath $file).Hash -eq $Digest) { return $file }
        throw "Digest mismatch in cache: $file. Nothing was executed."
    }
    foreach ($url in $Urls) {
        $temp = $file + '.' + [guid]::NewGuid().ToString('N') + '.partial'
        try {
            Write-Host "Fetching $url"
            Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $temp -TimeoutSec 900
            if ((Get-FileHash -Algorithm $Algo -LiteralPath $temp).Hash -ne $Digest) { throw 'Unexpected version or digest.' }
            Move-Item -LiteralPath $temp -Destination $file
            return $file
        } catch { Write-Warning $_.Exception.Message }
    }
    throw "Unable to retrieve the pinned version of $Name. See README for existing TeX Live setups."
}

if (!(Test-Path -LiteralPath $engine -PathType Leaf)) {
    if (Test-Path -LiteralPath $tex) { throw 'Incomplete .tools\TinyTeX directory. Choose a clean checkout.' }
    $filename = 'TinyTeX-v2026.12.04.zip'
    $url = 'https://github.com/rstudio/tinytex-releases/releases/download/v2026.12.04/' + $filename
    $archive = Get-PortableArchive $filename @($url) 'SHA256' '9f9bcabca00fa0a776cb709c090176baf8cf1e210ec4cd23d13ead35ba24cf97'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($archive, $tools)
}
$packages = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'chinese-packages.json') -Raw | ConvertFrom-Json
$mirrors = @('https://mirrors.ctan.org/systems/texlive/tlnet/archive/',
             'https://mirrors.tuna.tsinghua.edu.cn/CTAN/systems/texlive/tlnet/archive/')
$marker = Join-Path $tex '.visuallatex-cjk'
if (!(Test-Path -LiteralPath $marker -PathType Leaf)) {
    foreach ($item in $packages) {
        if ($item.name -notmatch '^[a-z0-9-]+$' -or !$item.relocated) {throw 'Unexpected package manifest entry.'}
        $name = $item.name + '.tar.xz'
        $urls = foreach ($mirror in $mirrors) {
            $mirror + $name
            $mirror + $item.name + '.r' + $item.revision + '.tar.xz'
        }
        $archive = Get-PortableArchive $name $urls SHA512 $item.sha512
        & tar.exe -xf $archive -C $dist
        if ($LASTEXITCODE -ne 0) { throw "Extraction failed: $name" }
    }
    $savedPath = $env:PATH
    try {
        $env:PATH = $bin + ';' + $savedPath
        & (Join-Path $bin 'mktexlsr.exe') $dist
        if ($LASTEXITCODE -ne 0) { throw 'Could not refresh local TeX files.' }
    } finally { $env:PATH = $savedPath }
    Set-Content -LiteralPath $marker -Value '2026.12.04'
}
& $engine --version
if ($LASTEXITCODE -ne 0) { throw 'Unable to start the local engine.' }
Write-Host 'XeLaTeX is ready. Run scripts\start.ps1.'
