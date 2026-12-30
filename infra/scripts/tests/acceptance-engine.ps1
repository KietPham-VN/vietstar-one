# The process boundary of the acceptance tests (acceptance-*.tests.ps1): the
# container engine and Terraform as PowerShell functions named like their
# executables, so every operator-script function above them, Invoke-Checked,
# Invoke-NativeCapture and Invoke-Docker included, is the real one. No process
# starts and nothing outside the scratch directory is read. Dot-sourced by
# acceptance-fixture.ps1.
#
# $fx is the world of one scenario:
#   containers  name -> Id, Image, Status (running, exited, created, paused, ...)
#   tfState     Terraform's state: address -> object name
#   networkRange  whether the instance network was created with a dynamic range
#   networkId, volumeBirth  the identity of the network, and when each volume was created
#   cluster     PostgreSQL's identifier of its cluster
#   log         every call across the boundary, in order
#   effects     what changed: create, remove, replace or start of an object, migrate, garage, backup
#   faults      Set-FakeFault: the calls that fail, by wildcard over the log line
#   caddyRead   a script block that answers Caddy's read of a routing file instead of the file
#   interrupt   @{ Apply = n; After = k }: the n-th apply stops after k of its changes

function New-FakeWorld {
    $script:fx = @{
        containers = [ordered] @{}; volumes = [Collections.Generic.List[string]]::new(); networks = [Collections.Generic.List[string]]::new()
        missingImages = [Collections.Generic.List[string]]::new(); tfState = [ordered] @{}; plans = @{}
        workspaces = [Collections.Generic.List[string]]::new(); log = [Collections.Generic.List[string]]::new()
        effects = [Collections.Generic.List[string]]::new(); faults = [Collections.Generic.List[hashtable]]::new()
        caddyRead = $null; interrupt = $null; networkRange = $false; given = @{}; networkId = ''; volumeBirth = @{}; cluster = '7400000000000000001'; applies = 0; serial = 0
    }
}

function Get-FakeAttached([string] $Network) { @($fx.containers.Values | Where-Object { $Network -in $_.Networks } | ForEach-Object { $_.Name }) }

# The next -Times calls whose log line matches fail (-1: every one).
function Set-FakeFault([string] $Pattern, [string] $Message = 'injected failure', [int] $Times = 1) {
    $fx.faults.Add(@{ Pattern = $Pattern; Message = $Message; Left = $Times })
}
function Get-FakeFault([string] $What) {
    foreach ($fault in $fx.faults) {
        if ($fault.Left -eq 0 -or $What -notlike $fault.Pattern) { continue }
        if ($fault.Left -gt 0) { $fault.Left-- }
        return $fault.Message
    }
}

# What a native command leaves: its exit code, its diagnostics on the error stream and its standard output.
function Complete-Fake([int] $Exit, $Out, [string] $Diagnostic) {
    $global:LASTEXITCODE = $Exit
    if ($Diagnostic) { Write-Error -Message $Diagnostic -ErrorAction Continue }
    $Out
}

# Garage and the servers live in the pod's network namespace (network_mode "container:<pod>"): no network and no address
# of their own, and the pod cannot be removed before them. Inspect shows the pod's for them, as Podman does (Docker: none).
function Add-FakeContainer([string] $Name, [string] $Image, [string] $Status = 'running') {
    $fx.serial++
    $pod = if ($Name -cmatch "^$prefix-(garage|server-\w+)$") { $fx.containers["$prefix-app"]?.Id }
    $fx.containers[$Name] = @{ Id = ('{0:x}' -f $fx.serial).PadLeft(64, 'c'); Name = $Name; Image = $Image; Status = $Status
        Labels = @{ 'io.vietstar-one.environment' = 'demo'; 'io.vietstar-one.instance' = $prefix; 'io.vietstar-one.purpose' = 'verify'; 'io.vietstar-one.managed-by' = 'terraform' }
        Networks = @(if (-not $pod) { "$prefix-network" }); NetworkMode = $(if ($pod) { "container:$pod" } else { 'bridge' })
        # The address the engine gives, where a test names one ($fx.given), until the next start.
        Address = "$($fx.given[$Name])" }
}
# What an engine answers when a container is removed that others are joined to; nothing when none is.
function Get-FakeDependents([string] $Name) {
    $id = $fx.containers[$Name]?.Id
    if (@($fx.containers.Values | Where-Object { $id -and $_.NetworkMode -ceq "container:$id" }).Count) { "container $id has dependent containers which must be removed before it" }
}

# A container as inspect shows it. Like Docker, a paused or restarting container still counts as running. A slot's
# renderer is healthy only while its server runs, as on a real engine: its health check asks the server. The containers
# named in $fx.sick never become healthy.
function Get-FakeInspect($Container) {
    $status = $Container.Status
    $server = $fx.containers[($Container.Name -replace '-web-(blue|green)$', '-server-$1')]
    $health = if ($server -and $server.Status -eq 'running' -and $Container.Name -cnotin $fx['sick']) { 'healthy' } else { 'unhealthy' }
    $holder = if ($Container.NetworkMode -like 'container:*') { @($fx.containers.Values | Where-Object { "container:$($_.Id)" -ceq $Container.NetworkMode })[0] } else { $Container }
    $networks = @{}
    foreach ($network in @(if ($holder) { $holder.Networks })) {
        $fixed = (Get-FixedAddresses).GetEnumerator() | Where-Object { $_.Value -ceq $holder.Name } | ForEach-Object { $_.Key }
        $networks[$network] = @{ IPAddress = $(if ($holder.Address) { $holder.Address } else { "$fixed" }) }
    }
    @{ Id = $Container.Id; Name = "/$($Container.Name)"; Image = (Get-FakeImage "$($Container.Image)").Id
        State = @{ Status = $status; Running = ($status -in 'running', 'paused', 'restarting'); Paused = ($status -eq 'paused'); Restarting = ($status -eq 'restarting')
            Dead = $false; OOMKilled = $false; ExitCode = 0; Health = $(if ($status -eq 'running') { @{ Status = $health } }) }
        Config = @{ Labels = $Container.Labels; Image = $Container.Image; Env = @('VIETSTAR_ENVIRONMENT=production'); Cmd = @(); Entrypoint = @() }
        HostConfig = @{ Memory = 268435456; NetworkMode = $Container.NetworkMode; PidMode = ''; IpcMode = ''; UTSMode = '' }; Mounts = @()
        NetworkSettings = @{ Networks = $(if ($networks.Count) { $networks }) } }
}
# A volume and a network as inspect shows them, by name or, for the network, by its identity.
function Get-FakeObject([string] $Kind, [string] $Name) {
    $labels = @{ 'io.vietstar-one.instance' = $prefix; 'io.vietstar-one.purpose' = 'verify' }
    if ($Kind -eq 'volume' -and $Name -in $fx.volumes) { return @{ Name = $Name; CreatedAt = $fx.volumeBirth[$Name]; Mountpoint = "/volumes/$Name"; Labels = $labels } }
    if ($Kind -eq 'network' -and $fx.networks.Count -and $Name -in $fx.networks[0], $fx.networkId) { return @{ Name = $fx.networks[0]; Id = $fx.networkId; Labels = $labels } }
}
function Get-FakeRow($Container) {
    $status = if ($Container.Status -eq 'running') { 'Up 2 hours (healthy)' } else { "$($Container.Status)" }
    @{ ID = $Container.Id; Names = $Container.Name; Name = $Container.Name; State = $Container.Status; Status = $status; Ports = ''; Image = $Container.Image
        Labels = (@($Container.Labels.Keys | Sort-Object | ForEach-Object { "$_=$($Container.Labels[$_])" }) -join ',')
        MemUsage = '64MiB / 256MiB'; CPUPerc = '0.50%' }
}
function Get-FakeImage([string] $Reference) {
    @{ Id = "sha256:$(([BitConverter]::ToString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($Reference))) -replace '-').ToLowerInvariant())"
        Size = 104857600; RepoDigests = @(); RepoTags = @($Reference)
        Config = @{ Labels = @{ 'org.opencontainers.image.revision' = "revision-of-$Reference" } } }
}

# The subset of Go templates the operator scripts use. A field or a construct this stand-in does not know
# stops the test with its name: it is never answered with a guess.
function Resolve-FakePath($Model, [string] $Path) {
    $value = $Model
    foreach ($part in @($Path.Split('.') | Where-Object { $_ })) {
        if ($value -isnot [Collections.IDictionary] -or -not $value.Contains($part)) { throw "acceptance engine: the stand-in has no field '$Path'." }
        $value = $value[$part]
    }
    , $value
}
function Format-FakeValue($Value) {
    if ($Value -is [bool]) { return "$Value".ToLowerInvariant() }
    if ($Value -is [Collections.IDictionary] -or $Value -is [array]) { return (ConvertTo-Json -InputObject $Value -Compress -Depth 8) }
    "$Value"
}
function Expand-FakeTemplate([string] $Template, $Model) {
    $options = [Text.RegularExpressions.RegexOptions]::Singleline
    $text = [regex]::Replace($Template, '\{\{\s*range\s+(\.[\w.]*)\s*\}\}\{\{\s*println\s+\.\s*\}\}\{\{\s*end\s*\}\}', {
            param($match) (@(Resolve-FakePath $Model $match.Groups[1].Value | ForEach-Object { $_ } | ForEach-Object { "$_" + "`n" }) -join '')
        }, $options)
    $text = [regex]::Replace($text, '\{\{\s*if\s+(\.[\w.]*)\s*\}\}(.*?)(?:\{\{\s*else\s*\}\}(.*?))?\{\{\s*end\s*\}\}', {
            param($match) if (Resolve-FakePath $Model $match.Groups[1].Value) { $match.Groups[2].Value } else { $match.Groups[3].Value }
        }, $options)
    $text = [regex]::Replace($text, '\{\{\s*json\s+(\.[\w.]*)\s*\}\}', { param($match) ConvertTo-Json -InputObject (Resolve-FakePath $Model $match.Groups[1].Value) -Compress -Depth 8 })
    $text = [regex]::Replace($text, '\{\{\s*index\s+(\.[\w.]*)\s+"([^"]*)"\s*\}\}', { param($match) "$((Resolve-FakePath $Model $match.Groups[1].Value)[$match.Groups[2].Value])" })
    $text = [regex]::Replace($text, '\{\{\s*(\.[\w.]*)\s*\}\}', { param($match) Format-FakeValue (Resolve-FakePath $Model $match.Groups[1].Value) })
    if ($text -match '\{\{') { throw "acceptance engine: the stand-in does not render the template '$Template'." }
    @($text.TrimEnd("`n") -split "`n")
}

# Splits an engine command line: options that take a value, switches, and the rest.
function Read-FakeArguments([string[]] $Argv, [string[]] $Valued) {
    $read = @{ Options = @{}; Filters = [Collections.Generic.List[string]]::new(); Rest = [Collections.Generic.List[string]]::new(); Switches = [Collections.Generic.List[string]]::new() }
    for ($i = 0; $i -lt $Argv.Count; $i++) {
        $item = $Argv[$i]
        if ($item -match '^(--[\w-]+)=(.*)$' -and $Matches[1] -in $Valued) { $name, $value = $Matches[1], $Matches[2] }
        elseif ($item -in $Valued) { $name, $value = $item, $Argv[++$i] }
        elseif ($item.StartsWith('-')) { $read.Switches.Add($item); continue }
        else { $read.Rest.Add($item); continue }
        if ($name -eq '--filter') { $read.Filters.Add($value) } else { $read.Options[$name] = $value }
    }
    $read
}
function Select-FakeObjects($Rows, $Filters) {
    $Rows = @($Rows | Where-Object { $_ })
    foreach ($filter in $Filters) {
        $key, $value = $filter -split '=', 2
        $Rows = @(switch ($key) {
                'name' { $Rows | Where-Object { $_.Names -match $value } }
                'label' { $Rows | Where-Object { $value -in ($_.Labels -split ',') -or ($value -notmatch '=' -and ($_.Labels -split ',' | Where-Object { $_.StartsWith("$value=") })) } }
                'status' { $Rows | Where-Object { $_.State -eq $value } }
                default { throw "acceptance engine: the stand-in does not filter by '$key'." }
            })
    }
    @($Rows)
}

function Invoke-FakeInspect([string] $Kind, [string[]] $Argv) {
    $read = Read-FakeArguments $Argv @('--format', '-f', '--type')
    $format = $read.Options['--format'] ?? $read.Options['-f']
    $out = [Collections.Generic.List[string]]::new()
    foreach ($name in $read.Rest) {
        $model = if ($Kind -eq 'image') { if ($name -notin $fx.missingImages) { Get-FakeImage $name } } elseif ($Kind -in 'volume', 'network') { Get-FakeObject $Kind $name } elseif ($fx.containers.Contains($name)) { Get-FakeInspect $fx.containers[$name] }
        if (-not $model) { return Complete-Fake 1 $out "Error: no such $Kind $name" }
        if ($format) { foreach ($line in Expand-FakeTemplate $format $model) { $out.Add($line) } } else { $out.Add((ConvertTo-Json -InputObject @($model) -Compress -Depth 8)) }
    }
    Complete-Fake 0 $out
}

function Invoke-FakeList([string] $Kind, [string[]] $Argv) {
    $read = Read-FakeArguments $Argv @('--format', '--filter', '-f')
    if ($read.Options['-f']) { $read.Filters.Add($read.Options['-f']) }
    $rows = if ($Kind -eq 'container') {
        @($fx.containers.Values | Where-Object { $_.Status -eq 'running' -or '--all' -in $read.Switches -or '-a' -in $read.Switches -or ($read.Filters | Where-Object { $_ -like 'status=*' }) } | ForEach-Object { Get-FakeRow $_ })
    } else {
        @($(if ($Kind -eq 'volume') { $fx.volumes } else { $fx.networks }) | ForEach-Object { @{ Name = $_; Names = $_; ID = $(if ($Kind -eq 'network') { $fx.networkId } else { $_ }); State = ''; Labels = "io.vietstar-one.environment=demo,io.vietstar-one.instance=$prefix" } })
    }
    $rows = Select-FakeObjects $rows $read.Filters
    $format = $read.Options['--format'] ?? $(if ($Kind -eq 'container') { '{{.ID}}' } else { '{{.Name}}' })
    Complete-Fake 0 @($rows | ForEach-Object { Expand-FakeTemplate $format $_ })
}

# Caddy's view of a routing file through its mount: only a running container can be asked.
function Invoke-FakeExec([string[]] $Argv) {
    # psql, whose options come before the container: the one question the scripts ask here is the cluster's identity.
    if ("$prefix-postgres" -in $Argv -and "$Argv" -like '*pg_control_system*') {
        if ($fx.containers["$prefix-postgres"]?.Status -ne 'running') { return Complete-Fake 125 @() "Error: $prefix-postgres is not running" }
        return Complete-Fake 0 @($fx.cluster)
    }
    $name, $command = $Argv[0], @($Argv | Select-Object -Skip 1)
    if (-not $fx.containers.Contains($name)) { return Complete-Fake 125 @() "Error: no container with name or ID "$name" found: no such container" }
    $status = $fx.containers[$name].Status
    if ($status -ne 'running') { return Complete-Fake 255 @() "Error: can only create exec sessions on running containers: container state improper ($status)" }
    if ($name -ne "$prefix-caddy" -or $command[0] -ne 'cat' -or $command[1] -notmatch '^/etc/caddy/live/(live|preview)$') { return Complete-Fake 0 @() }
    $role = $Matches[1]
    if ($fx.caddyRead) {
        $answer = & $fx.caddyRead $role
        if ($answer) { return Complete-Fake $answer.Exit @($answer.Out) $answer['Err'] }
    }
    $file = Join-Path (Join-Path (Join-Path $privateDir 'mounted-secrets') 'edge') $role
    if (-not (Test-Path -LiteralPath $file)) { return Complete-Fake 1 @() "cat: can't open '$($command[1])': No such file or directory" }
    Complete-Fake 0 @(Get-Content -LiteralPath $file)
}

function Invoke-FakeRun([string[]] $Argv) {
    $at = [array]::IndexOf($Argv, '/app/vietstar-admin')
    if ($at -lt 1) { throw "acceptance engine: the stand-in runs only the operator CLI, not '$($Argv -join ' ')'." }
    $image, $command = $Argv[$at - 1], $Argv[$at + 1]
    switch ($command) {
        'migrate' { $fx.effects.Add("migrate $image"); Complete-Fake 0 @() }
        'migrate-plan' { Complete-Fake 0 @('{"compatible":true,"pending":[],"pendingContract":[],"unknown":[],"migrations":[]}') }
        'migrate-status' { Complete-Fake 0 @('schema: up to date; pending []; unknown to this release []') }
        default { throw "acceptance engine: the stand-in does not run vietstar-admin $command." }
    }
}

function docker {
    $argv = @($args | ForEach-Object { "$_" })
    $line = "engine $($argv -join ' ')"
    $fx.log.Add($line)
    $failure = Get-FakeFault $line
    # The operator CLI reports its failures on standard output.
    if ($failure) { return $(if ($argv[0] -eq 'run') { Complete-Fake 1 @($failure) } else { Complete-Fake 125 @() $failure }) }
    $verb, $rest = $argv[0], @($argv | Select-Object -Skip 1)
    if ($verb -in 'container', 'image', 'volume', 'network') { $kind, $verb, $rest = $verb, $rest[0], @($rest | Select-Object -Skip 1) } else { $kind = 'container' }
    switch ($verb) {
        'inspect' { Invoke-FakeInspect $kind $rest }
        { $_ -in 'ls', 'ps' } { Invoke-FakeList $kind $rest }
        'exec' { Invoke-FakeExec $rest }
        'run' { Invoke-FakeRun $rest }
        'pull' { Complete-Fake 0 @() }
        'logs' { Complete-Fake 0 @("2026-01-01T00:00:00Z a line of $($rest[-1])") }
        'stats' { Complete-Fake 0 @($fx.containers.Values | Where-Object { $_.Name -in $rest } | ForEach-Object { Expand-FakeTemplate ($rest[[array]::IndexOf($rest, '--format') + 1]) (Get-FakeRow $_) }) }
        { $_ -in 'start', 'restart', 'unpause' } { foreach ($name in $rest) { $fx.containers[$name].Status = 'running'; if ($verb -eq 'restart') { $fx.containers[$name].Address = '' }; $fx.effects.Add("$verb $name") }; Complete-Fake 0 @() }
        { $_ -in 'stop', 'kill', 'pause' } { foreach ($name in @($rest | Where-Object { $fx.containers.Contains($_) })) { $fx.containers[$name].Status = if ($verb -eq 'pause') { 'paused' } else { 'exited' }; $fx.effects.Add("$verb $name") }; Complete-Fake 0 @() }
        'rm' {
            foreach ($name in @($rest | Where-Object { -not $_.StartsWith('-') })) {
                # By ID as well as by name; the network only while nothing is attached to it.
                if ($kind -eq 'container') { $name = @($fx.containers.Values | Where-Object { $_.Id -eq $name } | ForEach-Object { $_.Name }) + $name | Select-Object -First 1 }
                if ($kind -eq 'network') {
                    if ($name -eq $fx.networkId) { $name = $fx.networks[0] }
                    if (Get-FakeAttached $name) { return Complete-Fake 1 @() "Error: network $name has active endpoints" }
                }
                if ($kind -eq 'container' -and (Get-FakeDependents $name)) { return Complete-Fake 125 @() "Error: $(Get-FakeDependents $name)" }
                if ($kind -eq 'container') { $fx.containers.Remove($name) } elseif ($kind -eq 'image') { $fx.missingImages.Add($name) } elseif ($kind -eq 'volume') { $null = $fx.volumes.Remove($name) } else { $null = $fx.networks.Remove($name) }
                $fx.effects.Add("remove $name")
            }
            Complete-Fake 0 @()
        }
        default { throw "acceptance engine: the stand-in has no '$($argv -join ' ')'." }
    }
}
# No real engine or tool may run from these tests.
foreach ($name in 'podman', 'gh', 'tailscale', 'git', 'age', 'doppler') { Set-Item "function:$name" ([scriptblock]::Create("throw 'acceptance tests: the real $name must not run.'")) }
