import * as twgl from 'twgl';
import { noise, noiseDetail } from 'perlin-noise';
const v3 = twgl.v3;
const m4 = twgl.m4;

// Using performance.now():
// Including loading of the libraries up to just before the render loop:
// - THREE.js, unoptimized buffers: 200-250 ms (LOD = 4)
// - TWGL.js, optimized buffers: 70-100 ms (LOD = 4), 150 ms (LOD = 5)

// Future ideas:
// - Decouple geometry generation from property buffers population -- this way, you can have options to regenerate buffers without refreshing page
//    - Seeded random
//    - More inputs for customizing noise
// - Option to scroll sideways during equirect
// - Lines of latitude, tropics
// - Let raycasting work during equirect
// - Better heightmap color scale
// - Biased plate locations e.g. southern hemisphere
//     - Do not change plate locations; Instead, bias the southern hemisphere plates to be more continental than oceanic
// - Fix equirect seams!

// Base icosahedron -- adapted from THREE.js
const t = (1 + Math.sqrt(5)) / 2; // phi, golden ratio
// Pre-normalized vertices:
const icosaVertices = new Float32Array([-0.5257311082596874,0.8506508107373087,0,0.5257311082596874,0.8506508107373087,0,-0.5257311082596874,-0.8506508107373087,0,0.5257311082596874,-0.8506508107373087,0,0,-0.5257311082596874,0.8506508107373087,0,0.5257311082596874,0.8506508107373087,0,-0.5257311082596874,-0.8506508107373087,0,0.5257311082596874,-0.8506508107373087,0.8506508107373087,0,-0.5257311082596874,0.8506508107373087,0,0.5257311082596874,-0.8506508107373087,0,-0.5257311082596874,-0.8506508107373087,0,0.5257311082596874]);
const icosaIndices = new Float32Array([
    0, 11, 5, 	0, 5, 1, 	0, 1, 7, 	0, 7, 10, 	0, 10, 11,
    1, 5, 9, 	5, 11, 4,	11, 10, 2,	10, 7, 6,	7, 1, 8,
    3, 9, 4, 	3, 4, 2,	3, 2, 6,	3, 6, 8,	3, 8, 9,
    4, 9, 5, 	2, 4, 11,	6, 2, 10,	8, 6, 7,	9, 8, 1
]);

export class Hexasphere {
    constructor(subdivisions, jitterScale=0.025, numPlates=20) {
        // Start with icosahedron: 20 faces, 30 edges 
        // Every iteration, each face is subdivided into 4 more faces :. F = 20 * 4**n
        // Each face has 3 edges, each edge is shared by 2 triangles :. E = 3 * F / 2
        // Using Euler characteristic: https://en.wikipedia.org/wiki/Euler_characteristic
        // V - E + F = 2
        // V - (30 * 4**n) + (20 * 4**n) = 2
        // V = 10 * F**3 + 2
        // After the dual operator, each icosahedron vertex becomes a pentagonal/hexagonal face
        
        this.jitterScale = jitterScale;
        this.numPlates = numPlates;

        this.numCells = 10 * 4**subdivisions + 2;
        this.numTriangles = 20 * 4**subdivisions;

        // Per-cell properties
        this.vertices = new Float32Array(this.numCells * 3);
        this.vertices.set(icosaVertices, 0); // Seed geometry with initial icosahedron
        this.triangles = new Uint16Array(this.numTriangles * 3);
        this.triangles.set(icosaIndices, 0); // Seed geometry with initial icosahedron
        
        // Build vertex to triangle adjacency table. Later used to hold neighbors.
        const vertexToTriangles = new Uint16Array(this.numCells * 6); // We will just neglect the pentagons for easier indexing; 12 unused floats is no big deal
        const counts = new Uint8Array(this.numCells); // Can also index this later on when you need to see number of neighbors!

        // Buffer properties
        this.vertexBuffer = new Float32Array((this.numCells * 6 - 12) * 3);
        this.longitudeBuffer = new Float32Array(this.numCells * 6 - 12);
        this.indexBuffer = new Uint16Array(this.numCells * 12 - 36); // 4 triangles * 3 vertices, minus 12 triangles * 3 vertices for the pentagons (i.e. (4 * n - 12) * 3)
        this.plateIDs = new Uint8Array(this.numCells * 6 - 12);
        this.divergence = new Int8Array(this.triangles.buffer, 0, this.triangles.byteLength / 2); // Reuse triangles memory after it is no longer needed
        this.heightmap = new Int8Array(this.triangles.buffer, this.triangles.byteLength / 2, this.triangles.byteLength / 2); // Maybe switch to clamped array later?

        // Per-plate properties
        this.plateAngularVelocities = []; // This will hold vectors because it is a small array, and easier to do vector math

        this.totalMemory = this.vertices.byteLength + this.triangles.byteLength + this.vertexBuffer.byteLength + this.indexBuffer.byteLength + this.plateIDs.byteLength;
        // console.log(this.vertices.byteLength);
        // console.log(this.triangles.byteLength);
        // console.log(this.vertexBuffer.byteLength);
        // console.log(this.indexBuffer.byteLength);
        // console.log(this.plateIDs.byteLength);
        // console.log(this.divergence.byteLength);
        // console.log(this.heightmap.byteLength);

        // ======================================================
        // Subdivide
        // ======================================================

        let vertexPointer = icosaVertices.length / 3; // Generic pointer variable
        let indexPointer = icosaIndices.length; // Generic pointer variable

        const edgeMidpointCache = new Map();

        let getMid = (i, j) => {
            // const key = i < j ? `${i}_${j}` : `${j}_${i}`;
            const key = i < j ? (i << 16) | j : (j << 16) | i;
            if (edgeMidpointCache.has(key)) return edgeMidpointCache.get(key);

            let ix = this.vertices[i * 3];
            let iy = this.vertices[i * 3 + 1];
            let iz = this.vertices[i * 3 + 2];

            let jx = this.vertices[j * 3];
            let jy = this.vertices[j * 3 + 1];
            let jz = this.vertices[j * 3 + 2];

            let mx = (ix + jx) / 2;
            let my = (iy + jy) / 2;
            let mz = (iz + jz) / 2;

            let len = Math.sqrt(mx*mx + my*my + mz*mz);

            this.vertices[vertexPointer * 3] = mx / len;
            this.vertices[vertexPointer * 3 + 1] = my / len;
            this.vertices[vertexPointer * 3 + 2] = mz / len;
            
            edgeMidpointCache.set(key, vertexPointer);

            return vertexPointer++; // Returns current vertexPointer value, then adds 1 afterwards
        }

        for (let n = 0; n < subdivisions; n++) {
            const currNumTriangles = 20 * 4**n;

            for (let tri = 0; tri < currNumTriangles; tri++) {
                let a = this.triangles[tri * 3];
                let b = this.triangles[tri * 3 + 1];
                let c = this.triangles[tri * 3 + 2];

                const ab = getMid(a, b);
                const ac = getMid(a, c);
                const bc = getMid(b, c);

                // Replace initial triangle with smaller one
                this.triangles[tri * 3 + 1] = ab;
                this.triangles[tri * 3 + 2] = ac;

                // Add three new triangles
                this.triangles[indexPointer] = ab;
                this.triangles[indexPointer + 1] = b;
                this.triangles[indexPointer + 2] = bc;

                this.triangles[indexPointer + 3] = ab;
                this.triangles[indexPointer + 4] = bc;
                this.triangles[indexPointer + 5] = ac;
                
                this.triangles[indexPointer + 6] = ac;
                this.triangles[indexPointer + 7] = bc;
                this.triangles[indexPointer + 8] = c;

                indexPointer += 9;
            }
        }

        // ======================================================
        // Dual
        // ======================================================

        for (let tri = 0; tri < this.numTriangles; tri++) {
            let a = this.triangles[tri * 3];
            let b = this.triangles[tri * 3 + 1];
            let c = this.triangles[tri * 3 + 2];

            vertexToTriangles[a * 6 + (counts[a]++)] = tri;
            vertexToTriangles[b * 6 + (counts[b]++)] = tri;
            vertexToTriangles[c * 6 + (counts[c]++)] = tri;
        }
        
        // Based on https://computergraphics.stackexchange.com/questions/10522/understand-a-pseudo-angle-implementation
        // or https://stackoverflow.com/questions/16542042/fastest-way-to-sort-vectors-by-angle-without-actually-computing-that-angle
        // Same monotonicity as atan()
        let pseudoAngle = (x, y) => {
            let p = x / (Math.abs(x) + Math.abs(y)) // Taxicab normalization; cheaper than Euclidean
            if (y > 0) return 2 - p; // Resulting angle ranges from -1 to +3
            return p;
        }
        
        let normal = v3.create();
        let tangent = v3.create(); // Use the first midpoint as basis vector
        let bitangent = v3.create();

        let vertexBufferPointer = 0;
        let indexBufferPointer = 0;

        for (let i = 0; i < this.numCells; i++) {
            normal[0] = this.vertices[i * 3];
            normal[1] = this.vertices[i * 3 + 1];
            normal[2] = this.vertices[i * 3 + 2];

            let numNeighbors = counts[i];
            let currentNeighbors = [];

            for (let tri = 0; tri < numNeighbors; tri++) {
                let neighborTriangleIndex = vertexToTriangles[i * 6 + tri];
                let a = this.triangles[neighborTriangleIndex * 3];
                let b = this.triangles[neighborTriangleIndex * 3 + 1];
                let c = this.triangles[neighborTriangleIndex * 3 + 2];

                let ax = this.vertices[a * 3];
                let ay = this.vertices[a * 3 + 1];
                let az = this.vertices[a * 3 + 2];

                let bx = this.vertices[b * 3];
                let by = this.vertices[b * 3 + 1];
                let bz = this.vertices[b * 3 + 2];

                let cx = this.vertices[c * 3];
                let cy = this.vertices[c * 3 + 1];
                let cz = this.vertices[c * 3 + 2];

                let m = v3.create(
                    (ax + bx + cx) / 3,
                    (ay + by + cy) / 3,
                    (az + bz + cz) / 3
                );

                let local = v3.subtract(m, normal);

                let angle = 1; // Whatever the zero degree angle is in pseudo-angle space

                if (tri == 0) {
                    v3.copy(local, tangent) // Use first point as basis vector
                    v3.cross(normal, tangent, bitangent); // No need to normalize/orthogonalize since we are only comparing pseudo-angles
                }
                else {
                    let x = v3.dot(tangent, local);
                    let y = v3.dot(bitangent, local);
                    angle = pseudoAngle(x, y);
                }

                let ret = a; // Get the correct neighbor
                if (i == a) ret = b;
                else if (i == b) ret = c;

                currentNeighbors.push([angle, ret, m]);
            }
            
            currentNeighbors.sort((a, b) => a[0] - b[0]);

            let o = vertexBufferPointer; // Preserve vertexBufferPointer value for indices

            for (let tri = 0; tri < numNeighbors; tri++) { // Later on replace tri with k or some other variable to indicate corners, no longer triangles
                // Overwrite to save memory; Later we alias vertexToTriangles as this.neighbors
                vertexToTriangles[i * 6 + tri] = currentNeighbors[tri][1];
                
                let m = currentNeighbors[tri][2];

                this.vertexBuffer[vertexBufferPointer * 3] = m[0];
                this.vertexBuffer[vertexBufferPointer * 3 + 1] = m[1];
                this.vertexBuffer[vertexBufferPointer * 3 + 2] = m[2];

                let normalLong = Math.atan2(-normal[2], normal[0]);
                let mLong = Math.atan2(-m[2], m[0]);
                if (normalLong * mLong < 0) { // If opposite signs
                    if (mLong > 150 * Math.PI / 180) {
                        mLong = mLong - 2 * Math.PI;
                    }
                    else if (mLong < -150 * Math.PI / 180) {
                        mLong = mLong + 2 * Math.PI;
                    }
                }
                this.longitudeBuffer[vertexBufferPointer] = mLong;

                vertexBufferPointer += 1;
            }

            // Populate index buffer; unrolled instead of using a loop for easier logic
            this.indexBuffer[indexBufferPointer] = o + 1;
            this.indexBuffer[indexBufferPointer + 1] = o + 2;
            this.indexBuffer[indexBufferPointer + 2] = o;

            indexBufferPointer += 3;

            this.indexBuffer[indexBufferPointer] = o + 2;
            this.indexBuffer[indexBufferPointer + 1] = o + 3;
            this.indexBuffer[indexBufferPointer + 2] = o;

            indexBufferPointer += 3;

            this.indexBuffer[indexBufferPointer] = o + 3;
            this.indexBuffer[indexBufferPointer + 1] = o + 4;
            this.indexBuffer[indexBufferPointer + 2] = o;

            indexBufferPointer += 3;

            if (numNeighbors > 5) {
                this.indexBuffer[indexBufferPointer] = o + 4;
                this.indexBuffer[indexBufferPointer + 1] = o + 5;
                this.indexBuffer[indexBufferPointer + 2] = o;

                indexBufferPointer += 3;
            }
        }

        this.neighbors = vertexToTriangles;
        
        // Each triangle corresponds to one midpoint. After the midpoints are generated, we have no more need for the triangle buffer.
        // Therefore, we can reuse the memory for subsequent per-cell properties.
        // In this case, we use stresses, since plateID would requires the array to be cleared with zeros before plate propagation 
    }
    generatePlates(maxPlateSize) {
        // Seed plate IDs
        let queue = [];
        this.plateCentroids = new Float32Array(this.numPlates * 3);

        for (let plateID = 1; plateID < this.numPlates; plateID++) {
            let i = Math.floor(Math.random() * this.numCells);
            this.setBufferProperty(i, this.plateIDs, plateID);
            queue.push(i);
            
            this.plateCentroids[plateID * 3] = this.vertices[i * 3];
            this.plateCentroids[plateID * 3 + 1] = this.vertices[i * 3 + 1];
            this.plateCentroids[plateID * 3 + 2] = this.vertices[i * 3 + 2];
        }

        // Propagate plate IDs
        let plateSizes = new Uint16Array(this.numPlates); // .fill(1)
        let maxPlateSizes = new Array(this.numPlates).fill(this.numCells / 5); // Pacific Ocean
        // let maxPlateSizes = new Array(this.numPlates).fill(this.numPlates / 2); // At most, twice the size of the average

        // If no uniform maxPlateSize specified, use Earth-like distribution
        if (maxPlateSize == undefined) {
            let cellsPerSteradian = this.numCells / (4 * Math.PI);
            let steradians = 0;

            for (let n = 0; n < this.numPlates; n++) {
                // Power law distribution from Bird et al. (2003): https://agupubs.onlinelibrary.wiley.com/doi/full/10.1029/2001GC000252
                if (n < 7) {
                    steradians = (1 - 2.5)/7 * n + 2.5;
                }
                else {
                    steradians = (n / 7)**(-3);
                }
                // Pacific plate should remain oceanic
                // The rest of the largest plates are continental
                maxPlateSizes[n] = Math.floor(steradians * cellsPerSteradian); // Truncated
            }
            const pacific = maxPlateSizes[0];
            const macroplates = maxPlateSizes.slice(1, 7);
            const microplates = maxPlateSizes.slice(7);
            microplates.sort((a, b) => Math.random() - 0.5);
            maxPlateSizes = [pacific, ...microplates, ...macroplates];
        }
        
        while (queue.length > 0) {
            let selectedItem = Math.floor(Math.random() * queue.length);
            let i = queue[selectedItem];
            let plateID = this.getBufferProperty(i, this.plateIDs);
            let numNeighbors = i < 12 ? 5 : 6;
            let selectedNeighbor = Math.floor(Math.random() * numNeighbors); // Which singular neighbor to spread to in this round
            let canSpread = false;

            for (let j = 0; j < numNeighbors; j++) {
                let neighborID = this.neighbors[i * 6 + j];
                let neighborPlateID = this.getBufferProperty(neighborID, this.plateIDs);
                if (neighborPlateID == 0) {
                    // if (j == selectedNeighbor) { // Rougher plate edges -- good for lower LODs
                    if (true) { // Smoother plate edges -- good for higher LODs
                        if (plateSizes[plateID] < maxPlateSizes[plateID]) {
                            queue.push(neighborID);
                            this.setBufferProperty(neighborID, this.plateIDs, plateID);
                            plateSizes[plateID]++;

                            this.plateCentroids[plateID * 3] += this.vertices[neighborID * 3];
                            this.plateCentroids[plateID * 3 + 1] += this.vertices[neighborID * 3 + 1];
                            this.plateCentroids[plateID * 3 + 2] += this.vertices[neighborID * 3 + 2];
                        }
                        else {
                            canSpread = false;
                        }
                    }
                    else {
                        canSpread = true;
                    }
                }
            }
            if (!canSpread) {
                // queue.shift();
                queue.splice(selectedItem, 1);
            }
        }

        for (let plateID = 0; plateID < this.numPlates; plateID++) {
            // Normalize plate centroids
            let x = this.plateCentroids[plateID * 3];
            let y = this.plateCentroids[plateID * 3 + 1];
            let z = this.plateCentroids[plateID * 3 + 2];

            let len = Math.sqrt(x*x + y*y + z*z); // No need to divide by total number of cells in plate; this takes care of it
            
            this.plateCentroids[plateID * 3] = x / len;
            this.plateCentroids[plateID * 3 + 1] = y / len;
            this.plateCentroids[plateID * 3 + 2] = z / len;

            // Define plate velocities
            // Ensure Euler poles are 60deg apart from plate centroids, i.e. no rotating plates
            let phi = 2 * Math.PI * Math.random();
            let theta = Math.PI / 3 * (1 + Math.random()); // Only pick from within 60-120 degrees apart from the centroid
            let omega = Math.random();

            this.plateAngularVelocities.push([
                Math.sin(theta) * Math.cos(phi) * omega,
                Math.cos(theta) * omega,
                Math.sin(theta) * -Math.sin(phi) * omega // Positive z points to negative longitude
            ]);
        }

        // Populate stress buffer
        this.minDivergence = 1e9;
        this.maxDivergence = -1e9;
        for (let i = 0; i < this.numCells; i++) {
            let plateID = this.getBufferProperty(i, this.plateIDs); // REMEMBER TO USE THIS METHOD TO READ PLATE IDS AND STRESSES
            
            let r1 = [
                this.vertices[i * 3],
                this.vertices[i * 3 + 1],
                this.vertices[i * 3 + 2]
            ];

            let v1 = v3.cross(this.plateAngularVelocities[plateID], r1);

            let div = 0;
            
            let numNeighbors = i < 12 ? 5 : 6;
            for (let j = 0; j < numNeighbors; j++) {
                let neighborID = this.neighbors[i * 6 + j];
                let neighborPlateID = this.getBufferProperty(neighborID, this.plateIDs);
                
                let r2 = [
                    this.vertices[neighborID * 3],
                    this.vertices[neighborID * 3 + 1],
                    this.vertices[neighborID * 3 + 2]
                ];
                let v2 = v3.cross(this.plateAngularVelocities[neighborPlateID], r2);
                let delta_v = v3.subtract(v2, v1);
                let delta_r = v3.subtract(r2, r1);
                v3.normalize(delta_r, delta_r);

                div += v3.dot(delta_r, delta_v);
            }
            div = div / 4.0 * 128; // Normalize to Int8 range; Anything more than a quadruple junction is highly unlikely
            this.setBufferProperty(i, this.divergence, div); 
            this.minDivergence = Math.min(this.minDivergence, div);
            this.maxDivergence = Math.max(this.maxDivergence, div);
            // The maximum theoretical divergence is 6. However, a six-plate junction is highly unlikely.
        }
        console.log("Min divergence:", this.minDivergence);
        console.log("Min divergence:", this.maxDivergence);
        this.midrangeDivergence = (this.maxDivergence + this.minDivergence) * 0.5;
        console.log("Midrange divergence:", this.midrangeDivergence);
    }
    generateHeightmap(oceanicProportion=0.6, diffusionIterations=3, noiseScale=0.5, amplitude=64, continentalBias=32, octaves=4, falloff=0.6) {
        this.continentalCutoff = oceanicProportion * this.numPlates; // 0.6 oceanicProportion (Earth-like) means 40% coverage by continental plates
        
        for (let i = 0; i < this.numCells; i++) {
            let divergence = this.getBufferProperty(i, this.divergence);
            divergence = divergence + this.midrangeDivergence; // To ensure continental crust is always >0 height
            divergence = (divergence - this.minDivergence) / (this.maxDivergence - this.minDivergence) * 2.0 - 1.0; // Normalization

            let plateID = this.getBufferProperty(i, this.plateIDs);
            let isContinental = plateID >= this.continentalCutoff;

            // Piecewise heightmap function for oceanic vs. continental plates
            let height = isContinental ? -divergence * 127 : (divergence * 0.4 - 0.6) * 127;
            height = Math.min(Math.max(height, -127), 127);

            this.setBufferProperty(i, this.heightmap, height);
        }
        
        // Diffuse high and low heights to neighboring cells, and apply noise at the end
        let newHeights = new Int8Array(this.numCells * 6 - 12);
        noiseDetail(octaves, falloff);

        for (let n = 0; n < diffusionIterations; n++) {
            for (let i = 0; i < this.numCells; i++) {
                let height = this.getBufferProperty(i, this.heightmap);
                let plateID = this.getBufferProperty(i, this.plateIDs);

                if (plateID >= this.continentalCutoff) { // Don't blur oceans; trenches and MORs should remain sharp
                    let numNeighbors = i < 12 ? 5 : 6;
                    let mx = this.vertices[i * 3];
                    let my = this.vertices[i * 3 + 1];
                    let mz = this.vertices[i * 3 + 2];

                    for (let j = 0; j < numNeighbors; j++) {
                        let neighborID = this.neighbors[i * 6 + j];
                        let neighborHeight = this.getBufferProperty(neighborID, this.heightmap);

                        // Various parameters for tuning continental shelf. This is the most realistic one I've found
                        // if (Math.abs(neighborHeight) > Math.abs(height) && Math.random > 0.5) {
                        let continentalShelf = noise(mx / noiseScale + 2.85703, my / noiseScale + 6.22018, mz / noiseScale + 9.31096) < 0.5;
                        // let continentalShelf = noise(mx + 2.85703, my + 6.22018, mz + 9.31096) < 0.5;
                        // let continentalShelf = true;
                        // let continentalShelf = n < 1;
                        // if ((neighborHeight >= 0 && height >= 0 && neighborHeight > height) || (neighborHeight < 0 && height >= 0 && height < 50 && neighborHeight < height && continentalShelf)) {
                        if ((neighborHeight >= 0 && height >= 0 && neighborHeight > height) || (neighborHeight < 0 && height >= 0 && neighborHeight < height && continentalShelf)) {
                            height = neighborHeight;
                            height *= 0.7;
                        }
                    }
                    if (n == diffusionIterations - 1) {
                        height += (noise(mx / noiseScale + 3.11289, my / noiseScale + 4.55218, mz / noiseScale + 7.98134) * 2 - 1) * amplitude + continentalBias;
                    }
                }
                height = Math.min(Math.max(height, -127), 127);
                this.setBufferProperty(i, newHeights, height);
            }
            let tmp = this.heightmap;
            this.heightmap = newHeights;
            newHeights = tmp;
        }
    }
    getBufferProperty(cellID, property) {
        let offset = cellID < 12 ? cellID * 5 : cellID * 6 - 12; // Fortunately all of the pentagons are at the start
        return property[offset];
    }
    setBufferProperty(cellID, property, value) {
        let offset = cellID < 12 ? cellID * 5 : cellID * 6 - 12; // Fortunately all of the pentagons are at the start
        // If, when populating indexBuffer above, you make it so that o is the third vertex in every triangle
        // (in WebGL, the last vertex is the provoking vertex),
        // you only need to set that vertex and the "flat" qualifier takes care of the rest
        property[offset] = value;
    }
    
    addGeometry(gl) {
        this.uniforms = {
            equirect: true,
            layer: "5",
            side: false,
            jitterScale: this.jitterScale,
            continentalCutoff: this.continentalCutoff,
        };
        // Helpful: https://github.com/Jonathan-J8/three-materials-compiled/blob/main/materials/MeshDepthMaterial.vert.compiled.glsl
        this.programInfo = twgl.createProgramInfo(gl, [`#version 300 es
            uniform mat4 u_view;
            uniform mat4 u_projection;
            
            uniform bool equirect;
            uniform bool side;
            uniform float jitterScale;

            in vec3 position;
            in float longitude;
            in float plateID;
            in float divergence;
            in float heightmap;

            flat out float v_plateID;
            flat out float v_divergence;
            flat out float v_height;

            out vec2 v_latlong;

            // https://www.shadertoy.com/view/XlGcRh
            vec3 hashwithoutsine33(vec3 p3) {
                p3 = fract(p3 * vec3(.1031, .1030, .0973));
                p3 += dot(p3, p3.yxz+33.33);
                return fract((p3.xxy + p3.yxx)*p3.zyx);
            }
            
            void main() {
                vec3 pos = position;
                pos += hashwithoutsine33(pos) * jitterScale;
                pos = normalize(pos);

                if (equirect) {
                    float latitude = asin(pos.y);
                    float jitteredLongitude = atan(-pos.z, pos.x);

                    if (longitude <= -3.14159265359) jitteredLongitude -= 6.28318530718;
                    
                    v_latlong = vec2(longitude, latitude);
                    // v_latlong = vec2(jitteredLongitude, latitude);

                    gl_Position = vec4(
                        jitteredLongitude / 3.14159265359,
                        // longitude / 3.14159265359,
                        latitude / 1.57079632679,
                        0.0,
                        1.0
                    );

                    if (side) {
                        gl_Position.x += 2.0;
                    }

                }
                else {
                    gl_Position = u_projection * u_view * vec4(pos, 1.0);
                }
                v_plateID = plateID;
                v_divergence = divergence;
                v_height = heightmap;
            }
        `, `#version 300 es
        
            precision mediump float;

            uniform bool equirect;
            uniform int layer;
            uniform float continentalCutoff;

            flat in float v_plateID;
            flat in float v_divergence;
            flat in float v_height;

            in vec2 v_latlong;

            out vec4 color;

            // Useful: https://dev.thi.ng/gradients/
            vec3 palette(float t, vec3 a, vec3 b, vec3 c, vec3 d) {
                return a + b * cos(6.28318 * (c * t + d));
            }
            
            // Taken from: https://www.shadertoy.com/view/3lBXR3
            vec3 viridis(float t) {
                const vec3 c0 = vec3(0.2777273272234177, 0.005407344544966578, 0.3340998053353061);
                const vec3 c1 = vec3(0.1050930431085774, 1.404613529898575, 1.384590162594685);
                const vec3 c2 = vec3(-0.3308618287255563, 0.214847559468213, 0.09509516302823659);
                const vec3 c3 = vec3(-4.634230498983486, -5.799100973351585, -19.33244095627987);
                const vec3 c4 = vec3(6.228269936347081, 14.17993336680509, 56.69055260068105);
                const vec3 c5 = vec3(4.776384997670288, -13.74514537774601, -65.35303263337234);
                const vec3 c6 = vec3(-5.435455855934631, 4.645852612178535, 26.3124352495832);

                return c0+t*(c1+t*(c2+t*(c3+t*(c4+t*(c5+t*c6)))));
            }
            vec3 turbo(float t) {
                const vec3 c0 = vec3(0.1140890109226559, 0.06288340699912215, 0.2248337216805064);
                const vec3 c1 = vec3(6.716419496985708, 3.182286745507602, 7.571581586103393);
                const vec3 c2 = vec3(-66.09402360453038, -4.9279827041226, -10.09439367561635);
                const vec3 c3 = vec3(228.7660791526501, 25.04986699771073, -91.54105330182436);
                const vec3 c4 = vec3(-334.8351565777451, -69.31749712757485, 288.5858850615712);
                const vec3 c5 = vec3(218.7637218434795, 67.52150567819112, -305.2045772184957);
                const vec3 c6 = vec3(-52.88903478218835, -21.54527364654712, 110.5174647748972);

                return c0+t*(c1+t*(c2+t*(c3+t*(c4+t*(c5+t*c6)))));
            }

            void main() {
                if (layer == 0) {
                    color = vec4(turbo(v_plateID / 20.0), 1.0);
                }
                else if (layer == 1) {
                    color = vec4(viridis(v_divergence * 0.5 + 0.5), 1.0);
                }
                else if (layer == 2) {
                    color = vec4(turbo(v_plateID / 20.0), 1.0);
                    color.rgb *= v_divergence * 0.5 + 0.5;
                }
                else if (layer == 3) {
                    color = vec2(v_height * 0.5 + 0.5, 1.0).xxxy;
                }
                else if (layer == 4) {
                    color = mix(vec4(0.0, 0.424, 0.612, 1.0), vec4(0.612, 0.251, 0.0, 1.0), step(continentalCutoff, v_plateID));
                    color.rgb *= v_height * 0.5 + 0.5;
                }
                else if (layer == 5) {
                    if (v_height < 0.0) {
                        float t = clamp(v_height + 1.0, 0.0, 1.0);
                        color = vec4(palette(
                            t,
                            vec3(0.000, 0.000, 0.600),
                            vec3(0.000, 1.000, 0.300),
                            vec3(0.500, 0.250, 0.500),
                            vec3(0.000, 0.650, 0.500)
                        ), 1.0);
                    }
                    else {
                        float t = clamp(v_height, 0.0, 1.0);
                        color = vec4(palette(
                            t,
                            vec3(0.100, 0.700, 0.000),
                            vec3(1.000, 0.400, 1.000),
                            vec3(0.300, 0.500, 0.500),
                            vec3(0.700, 0.450, 0.500)
                        ), 1.0);
                    }
                    color.rgb = color.rgb * 0.7 + 0.1;
                }
                    
                // Remove striping artifacts (or at least minimize them until I figure out a better solution)
                if (equirect) {
                    if (abs(dFdx(v_latlong.x)) < 0.0002) {
                        // color = vec4(1.0, 0.0, 0.0, 1.0);
                        discard;
                    }
                }
            }
        `]);

        this.bufferInfo = twgl.createBufferInfoFromArrays(gl, {
            position:   { numComponents: 3, data: this.vertexBuffer },
            longitude:  { numComponents: 1, data: this.longitudeBuffer },
            plateID:    { numComponents: 1, data: this.plateIDs, normalize: false },
            divergence: { numComponents: 1, data: this.divergence, normalize: true },
            heightmap:  { numComponents: 1, data: this.heightmap, normalize: true },
            indices:    { numComponents: 3, data: this.indexBuffer },
        });
    }
    render(gl, view, projection) {
        // Don't need world matrix because it doesn't need to be moved
        this.uniforms.u_view = view;
        this.uniforms.u_projection = projection; // If these matrices are multiplied in shader, no other use in separating, can just premultiply them here?

        gl.useProgram(this.programInfo.program);
        twgl.setBuffersAndAttributes(gl, this.programInfo, this.bufferInfo);
        twgl.setUniforms(this.programInfo, this.uniforms);
        gl.drawElements(gl.TRIANGLES, this.bufferInfo.numElements, gl.UNSIGNED_SHORT, 0); // For indexed geometry

        if (this.uniforms.equirect) {
            this.uniforms.side = true;
            twgl.setUniforms(this.programInfo, this.uniforms);
            twgl.drawBufferInfo(gl, this.bufferInfo);
            this.uniforms.side = false;
        }
    }
}