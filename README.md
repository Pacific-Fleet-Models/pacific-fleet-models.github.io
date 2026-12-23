# Pacific Fleet Models

Interactive 3D models of the ships and aircraft in Pacific Fleet, a WWII Pacific naval strategy game. A static site; open `index.html` through any web server.

Each folder is one page: its name, its text and its list of models. The pages share the viewer in `viewer/` (WebGL 2, nothing loaded from other sites), which reads `models/<id>.json` (the part tree) and `meshes/<name>.glb.gz`. The pages, the shared files, the meshes and the thumbnails are written by a script in the game's repository; change them there, not here.
