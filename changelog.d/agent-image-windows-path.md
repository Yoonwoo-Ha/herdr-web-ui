### Fixed
- A screenshot or picture an agent shows in Chat as `![alt](B:\folder\shot.png)` or `![alt](B:/folder/shot.png)`
  on a Windows PC now loads. Ovis read the drive letter as a web address scheme and refused the path, so Chat
  showed only the alt text. Network shares and other files outside what the file viewer already allows are
  still refused. (by @dudedagger42)
