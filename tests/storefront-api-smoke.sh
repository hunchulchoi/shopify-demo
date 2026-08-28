#!/usr/bin/env bash
set -euo pipefail

base_url="${STOREFRONT_PUBLIC_URL:-https://shopify-demo.devfor.link}"
cookie_jar="$(mktemp)"
html_file="$(mktemp)"
cart_mutated=0

stage() {
  printf 'smoke: %s\n' "$1"
}

cart_post() {
  local path="$1"
  local body="$2"
  curl --fail --silent --show-error \
    -c "$cookie_jar" \
    -b "$cookie_jar" \
    -H 'content-type: application/json' \
    -d "$body" \
    "$base_url$path"
}

clear_cart() {
  cart_post '/cart/clear.js' '{}'
}

assert_cart_state() {
  local cart="$1"
  local item_count="$2"
  local quantity="$3"
  node -e '
    const cart = JSON.parse(process.argv[1]);
    const itemCount = Number(process.argv[2]);
    const quantity = Number(process.argv[3]);
    const item = cart.items?.find((entry) => entry.variant_id === 48022445392009);
    if (cart.item_count !== itemCount) process.exit(1);
    if (itemCount === 0 && cart.items?.length !== 0) process.exit(1);
    if (itemCount !== 0 && item?.quantity !== quantity) process.exit(1);
  ' "$cart" "$item_count" "$quantity"
}

check_html() {
  local path="$1"
  local identity="$2"
  curl --fail --silent --show-error \
    -H 'Accept: text/html' \
    -o "$html_file" \
    "$base_url$path"
  grep --fixed-strings --quiet "$identity" "$html_file"
}

cleanup() {
  if [[ "$cart_mutated" == 1 ]]; then
    clear_cart >/dev/null || true
  fi
  rm -f "$cookie_jar" "$html_file"
}
trap cleanup EXIT

stage 'product JSON'
product="$(curl --fail --silent --show-error "$base_url/products/ambient-pantry-box.js")"
node -e 'const x=JSON.parse(process.argv[1]); if(x.handle!=="ambient-pantry-box") process.exit(1)' "$product"

stage 'predictive search'
search="$(curl --globoff --fail --silent --show-error "$base_url/search/suggest.json?q=dumpling&resources[type]=product")"
node -e 'const x=JSON.parse(process.argv[1]); if(!x.resources?.results?.products?.length) process.exit(1)' "$search"

stage 'cart add'
cart_mutated=1
added="$(cart_post '/cart/add.js' '{"id":48022445392009,"quantity":1}')"
node -e '
  const item = JSON.parse(process.argv[1]);
  if (item.variant_id !== 48022445392009 || item.quantity !== 1) process.exit(1);
' "$added"

stage 'cart read'
cart="$(curl --fail --silent --show-error -c "$cookie_jar" -b "$cookie_jar" "$base_url/cart.js")"
assert_cart_state "$cart" 1 1

stage 'cart update'
updated="$(cart_post '/cart/update.js' '{"updates":{"48022445392009":2}}')"
assert_cart_state "$updated" 2 2

stage 'cart change'
changed="$(cart_post '/cart/change.js' '{"line":1,"quantity":3}')"
assert_cart_state "$changed" 3 3

stage 'cart clear'
cleared="$(clear_cart)"
assert_cart_state "$cleared" 0 0

stage 'cart read after clear'
cart="$(curl --fail --silent --show-error -c "$cookie_jar" -b "$cookie_jar" "$base_url/cart.js")"
assert_cart_state "$cart" 0 0
cart_mutated=0

stage 'HTML route identities'
check_html '/' 'class="storefront-home"'
check_html '/collections/all' 'class="collection-products"'
check_html '/cart' '<section class="cart"'
check_html '/jest/' '<h1>Shipping estimator lab</h1>'
