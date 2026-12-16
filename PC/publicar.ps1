# Publica la última versión de PC en GitHub (repositorio CISUR, carpeta PC).
# GitHub Pages la actualiza sola en uno o dos minutos:
#   https://stevensacoski.github.io/CISUR/PC/app/
#
# Uso (en PowerShell, desde esta carpeta):  .\publicar.ps1
# Publica lo que ya está guardado con git (commit) en este proyecto.

$ErrorActionPreference = 'Stop'
$proyecto = $PSScriptRoot
$repo = Join-Path (Split-Path $proyecto -Parent) 'CISUR-repo'

if (-not (Test-Path $repo)) {
  git clone https://github.com/stevensacoski/CISUR.git $repo
  git -C $repo config user.name 'CISUR PC'
  git -C $repo config user.email 'pc@cisur.invalid'
}

git -C $repo pull --ff-only
git -C $repo subtree pull --prefix=PC $proyecto main -m 'Actualizar PC'
git -C $repo push
Write-Host ''
Write-Host 'Listo. En uno o dos minutos: https://stevensacoski.github.io/CISUR/PC/app/'
