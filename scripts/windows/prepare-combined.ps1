# Generate the local benchmark fixtures without reading the user's music library.
$ErrorActionPreference='Stop'
$folder=(Resolve-Path "$PSScriptRoot/../../target/benchmarks").Path
if (!(Test-Path "$folder/combined-music.m4a")) {
    # A repeating eight-note arpeggio with a pulsed bass and soft decay.
    $notes = '220','329.63','440','523.25','196','293.66','392','493.88'
    $seq = ($notes | ForEach-Object {
        $i = [array]::IndexOf($notes, $_)
        "eq(mod(floor(t*4),8),$i)*sin(2*PI*$_*t)"
    }) -join '+'
    $sound = "aevalsrc=exprs='0.28*($seq)*exp(-10*mod(t,0.25))+0.12*sin(2*PI*110*t)*exp(-4*mod(t,0.5))':d=30:s=48000"
    ffmpeg -nostdin -loglevel error -n -f lavfi -i $sound -ac 2 -c:a aac -b:a 160k "$folder/combined-music.m4a"
    if ($LASTEXITCODE) { throw 'Audio generation failed' }
}
if (!(Test-Path "$folder/combined-2160.mp4")) {
    ffmpeg -nostdin -loglevel error -n -f lavfi -i 'testsrc2=size=3840x2160:rate=30' -i "$folder/stage1-1080p.mp4" -map 0:v -map 1:a -t 30 -c:v libx264 -preset ultrafast -crf 24 -threads 6 -pix_fmt yuv420p -c:a copy "$folder/combined-2160.mp4"
    if ($LASTEXITCODE) { throw '4K generation failed' }
}
