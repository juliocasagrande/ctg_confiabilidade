$app = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$nssm = Join-Path $app 'nssm.exe'
$node = "C:\Program Files\nodejs\node.exe"
$servico = "AppEngenharia"

New-Item -ItemType Directory -Path "$app\logs" -Force

# Instalação e diretório da aplicação
& $nssm install $servico $node
& $nssm set $servico AppDirectory $app
& $nssm set $servico AppParameters "server.js"
& $nssm set $servico DisplayName "App Engenharia"

# Inicialização automática e reinício em caso de encerramento
& $nssm set $servico Start SERVICE_AUTO_START
& $nssm set $servico AppExit Default Restart
& $nssm set $servico AppRestartDelay 5000

# Logs com rotação em 10 MB
& $nssm set $servico AppStdout "$app\logs\stdout.log"
& $nssm set $servico AppStderr "$app\logs\stderr.log"
& $nssm set $servico AppRotateFiles 1
& $nssm set $servico AppRotateOnline 1
& $nssm set $servico AppRotateBytes 10485760

& $nssm start $servico
