#!/usr/bin/env bash
set -euo pipefail

base_url="${STOREFRONT_PUBLIC_URL:-https://shopify-demo.devfor.link}"
cookie_jar="$(mktemp)"
cart_mutated=0

clear_cart() {
  curl --fail --silent --show-error \
    -c "$cookie_jar" \
    -b "$cookie_jar" \
    -H 'content-type: application/json' \
    -d '{}' \
    "$base_url/cart/clear.js" >/dev/null
}

cleanup() {
  if [[ "$cart_mutated" == 1 ]]; then
    clear_cart || true
  fi
  rm -f "$cookie_jar"
}
trap cleanup EXIT

product="$(curl --fail --silent --show-error "$base_url/products/ambient-pantry-box.js")"
node -e 'const x=JSON.parse(process.argv[1]); if(x.handle!=="ambient-pantry-box") process.exit(1)' "$product"

search="$(curl --globoff --fail --silent --show-error "$base_url/search/suggest.json?q=dumpling&resources[type]=product")"
node -e 'const x=JSON.parse(process.argv[1]); if(!x.resources?.results?.products?.length) process.exit(1)' "$search"

curl --fail --silent --show-error \
  -c "$cookie_jar" \
  -b "$cookie_jar" \
  -H 'content-type: application/json' \
  -d '{"id":48022445392009,"quantity":1}' \
  "$base_url/cart/add.js" >/dev/null
cart_mutated=1

cart="$(curl --fail --silent --show-error -c "$cookie_jar" -b "$cookie_jar" "$base_url/cart.js")"
node -e 'const x=JSON.parse(process.argv[1]); if(x.item_count!==1) process.exit(1)' "$cart"

clear_cart
cart_mutated=0

for path in / /collections/all /cart /jest/; do
  curl --fail --silent --show-error \
    -H 'Accept: text/html' \
    -o /dev/null \
    "$base_url$path"
done
