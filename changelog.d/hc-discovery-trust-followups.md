### Fixed
- herdr-core discovery finds hc in a Linux folder whose ACL raises its mask (or that has a default
  ACL) when nobody else can write it, instead of refusing it as group-writable.
- On macOS, looking for herdr-core no longer stalls the server every five minutes re-reading each
  folder's ACL: an answer is kept until the folder changes.
- On Windows, the hc that discovery checked is the one that runs: a link on the way to it can no
  longer be repointed after the check.
