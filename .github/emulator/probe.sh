B='https://www.jiosaavn.com/api.php?_format=json&_marker=0&api_version=4&ctx=web6dot0'
get() { curl -s --max-time 30 -A 'Mozilla/5.0' -b 'L=tamil' "$B&$1"; }
echo "PROBE getAlbums"; get '__call=content.getAlbums&n=20&p=1' | jq -rc '(.data // .)[]? | "PROBE A \(.year) \(.language) \(.type) \(.id) \(.title)"' | head -20
for q in 'tamil%20new%20releases' 'latest%20tamil' 'tamil%20top%2050'; do echo "PROBE playlists $q"; get "__call=search.getPlaylistResults&n=8&p=1&q=$q" | jq -r '.results[]? | "PROBE P \(.id) | \(.title) | \(.more_info.language) | \(.more_info.song_count)"'; done
echo "PROBE launch"; get '__call=webapi.getLaunchData' | jq -r '(.new_trending[]?|"PROBE T \(.type) \(.language) \(.id) \(.title)"), (.new_albums[]?|"PROBE N \(.year) \(.language) \(.type) \(.id) \(.title)"), (.charts[]?|"PROBE C \(.id) \(.title)")' | head -40
