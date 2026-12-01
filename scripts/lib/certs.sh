#!/usr/bin/env bash
# Shared ephemeral TLS certificate and container trust store helpers.

generate_test_ca_and_leaf() {
  local certdir=$1
  local ca_cn=$2
  mkdir -p "$certdir"
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 \
    -keyout "$certdir/ca.key" -out "$certdir/ca.crt" \
    -subj "/CN=$ca_cn" >/dev/null 2>&1
  openssl req -newkey rsa:2048 -nodes \
    -keyout "$certdir/localhost.key" -out "$certdir/localhost.csr" \
    -subj '/CN=localhost' >/dev/null 2>&1
  printf 'subjectAltName=DNS:localhost,IP:127.0.0.1,IP:::1\nextendedKeyUsage=serverAuth\n' > "$certdir/leaf.ext"
  openssl x509 -req -in "$certdir/localhost.csr" -CA "$certdir/ca.crt" -CAkey "$certdir/ca.key" \
    -CAcreateserial -days 1 -extfile "$certdir/leaf.ext" -out "$certdir/localhost.crt" >/dev/null 2>&1
}

trust_test_ca() {
  local ca_crt=$1
  local cert_name=$2
  cp "$ca_crt" "/usr/local/share/ca-certificates/${cert_name}.crt"
  update-ca-certificates >/dev/null 2>&1
  mkdir -p /root/.pki/nssdb
  if [ ! -f /root/.pki/nssdb/cert9.db ]; then
    certutil -N --empty-password -d sql:/root/.pki/nssdb
  fi
  certutil -A -n "$cert_name" -t 'C,,' -i "$ca_crt" -d sql:/root/.pki/nssdb
}
