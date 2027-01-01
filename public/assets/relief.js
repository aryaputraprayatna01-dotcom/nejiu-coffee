// Turns a flat cutout into a photo with depth: each pixel shifts by its value in "<name>-depth.webp".
// The edge has depth 0, so the outline stays put while the middle turns.
(() => {
  const vertex = 'attribute vec2 a; varying vec2 v; void main() { v = a * .5 + .5; gl_Position = vec4(a, 0., 1.); }';
  const fragment = `precision highp float;
    varying vec2 v; uniform sampler2D photo; uniform sampler2D depth; uniform vec2 tilt;
    void main() {
      vec2 p = v;
      for (int i = 0; i < 10; i++) p = v + tilt * texture2D(depth, p).r * .085;
      vec4 color = texture2D(photo, p);
      float e = .014;
      vec2 slope = vec2(texture2D(depth, p + vec2(e, 0.)).r - texture2D(depth, p - vec2(e, 0.)).r,
                        texture2D(depth, p + vec2(0., e)).r - texture2D(depth, p - vec2(0., e)).r);
      color.rgb *= 1. + clamp(dot(slope, tilt) * 1.6, -.2, .2);
      gl_FragColor = color;
    }`;

  const loadImage = async (src) => { const image = new Image(); image.src = src; await image.decode(); return image; };

  // Returns null without WebGL; callers then keep the plain <img>.
  window.createRelief = (canvas) => {
    const gl = canvas.getContext('webgl', { premultipliedAlpha: true });
    if (!gl) return null;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(gl.getAttribLocation(program, 'a'), 2, gl.FLOAT, false, 0, 0);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    const tiltLocation = gl.getUniformLocation(program, 'tilt');
    ['photo', 'depth'].forEach((name, unit) => {
      gl.uniform1i(gl.getUniformLocation(program, name), unit);
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, wrap, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    });
    const upload = (unit, image) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, unit === 0);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    };

    let wanted = '';
    let shown = '';
    const tilt = (x, y) => {
      if (!shown) return;
      gl.uniform2f(tiltLocation, x, y);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    return {
      tilt,
      // Resolves to false when the files fail or another photo was asked for meanwhile.
      async show(src) {
        wanted = src;
        if (shown === src) return true;
        try {
          const [photo, depth] = await Promise.all([loadImage(src), loadImage(src.replace('.webp', '-depth.webp'))]);
          if (wanted !== src) return false;
          canvas.width = photo.naturalWidth;
          canvas.height = photo.naturalHeight;
          gl.viewport(0, 0, canvas.width, canvas.height);
          upload(0, photo);
          upload(1, depth);
          shown = src;
          tilt(0, 0);
          return true;
        } catch { return false; }
      }
    };
  };
})();
