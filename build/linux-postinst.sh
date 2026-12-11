#!/bin/sh
# Cache the Linux SMBIOS fields while dpkg still has root.  The desktop app runs
# as a normal user and cannot read /sys/class/dmi/id/* on UOS/Kylin.
set -eu

install -d -m 755 /var/lib/yfyw
{
  for file in /sys/class/dmi/id/product_uuid /sys/class/dmi/id/board_serial /sys/class/dmi/id/product_serial; do
    if [ -r "$file" ]; then
      tr -d '\r\n' < "$file" 2>/dev/null || true
      printf '\n'
    else
      printf '\n'
    fi
  done
} > /var/lib/yfyw/hwid-raw
chmod 644 /var/lib/yfyw/hwid-raw
exit 0
