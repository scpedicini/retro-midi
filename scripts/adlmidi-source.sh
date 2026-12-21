# Sourced by both engine builds after fetch-deps.sh. Keep the dependency checkout pristine.
# A change to the patch invalidates both static libraries, even at the same upstream commit.
ADL_ID="$(git -C "$ADL" rev-parse HEAD) $(git hash-object scripts/adlmidi.patch)"

prepare_adlmidi_source() {
    local dest="$1"
    mkdir -p "$dest"
    git -C "$ADL" archive HEAD | tar -xf - -C "$dest"
    patch -d "$dest" -p1 < scripts/adlmidi.patch
}
