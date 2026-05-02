# Plate Tectonics

After completing a geophysics course in uni (which I had no business taking yet it ended up being one of my favorite courses), I was inspired to make a tectonics simulation for worldbuilding. This is not the first I've seen out there, nor the best one, but it helped improve my understanding.

Initially I tried to make a time-based physically-accurate simulation, but my potato laptop can't handle it...so instead I settled for generating a random arrangement of plates, angular velocities, and buildig a heightmap based on the divergence along the boundaries.

A secondary challenge in this project was using a sphere covered in hexagons. I have done many square grid-based simulations in the past, but I feel like hexagons look nicer and more realistic (consider: triple junctions, convection cell patterns, etc.). It was generated as the dual of a geodesic recursively-subdivided icosahedron.

A tertiary challenge was optimization. Due to the large geometry, this involved creative memory management and learning a new library, [TWGL.js](https://twgljs.org/) rather than THREE.js. Initializarion went from 250 ms to 70 ms, with LOD = 4.

Like all art projects, this is never fully complete. Fine aesthetic adjustments, bug fixes, and features shall eventually be made which do not really affect usability. Cleaner topography was intended to be drawn over this map anyways in Inkscape or Illustrator. 