/**
 * Servidor educativo estilo MCP (JSON-RPC 2.0) + bucle de Agente con Tool Calling.
 * Autor: Ricardo Ramones (IngRRQ)
 * Nota:  Implementación sin dependencias con datos sintéticos para demostrar el
 *        protocolo subyacente (tools/list, tools/call, validación de esquemas).
 * Ejecución: node server_mcp_demo.js
 */

// Datos operativos sintéticos (anonimizados)
const DATOS_RAMPAS = {
  "rampa 1": { estado: "OCUPADA", operacion: "RECEPCION", avancePct: 75, cajasProcesadas: 315 },
  "rampa 2": { estado: "DISPONIBLE", operacion: "NINGUNA", avancePct: 0, cajasProcesadas: 0 },
  "rampa 3": { estado: "EN OBSERVACION", operacion: "RECEPCION", avancePct: 40, cajasProcesadas: 120 },
};

const META_CAJAS_HORA = 160;

// Registro de herramientas con contrato JSON Schema (similar a MCP)
const HERRAMIENTAS = [
  {
    name: "calcular_productividad_turno",
    description: "Calcula horas efectivas y cajas/hora soportando turnos que cruzan medianoche.",
    inputSchema: {
      type: "object",
      properties: {
        cajas: { type: "number", minimum: 0 },
        horaInicio: { type: "string", pattern: "^\\d{1,2}:\\d{2}$" },
        horaFin: { type: "string", pattern: "^\\d{1,2}:\\d{2}$" },
      },
      required: ["cajas", "horaInicio", "horaFin"],
    },
  },
  {
    name: "consultar_estado_rampa",
    description: "Consulta el estado operativo actual de una rampa logística específica.",
    inputSchema: {
      type: "object",
      properties: {
        rampa: { type: "string", description: "Ejemplo: Rampa 1, Rampa 2, Rampa 3" },
      },
      required: ["rampa"],
    },
  },
];

function parseHoraMinutos(horaStr) {
  const match = String(horaStr ?? "").trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

function ejecutarHerramienta(nombre, args) {
  if (!args || typeof args !== "object") {
    return { error: "Los argumentos deben ser un objeto JSON válido." };
  }

  if (nombre === "calcular_productividad_turno") {
    const { cajas, horaInicio, horaFin } = args;
    if (typeof cajas !== "number" || !Number.isFinite(cajas) || cajas < 0) {
      return { error: "El campo 'cajas' debe ser un número mayor o igual a 0." };
    }

    const minInicio = parseHoraMinutos(horaInicio);
    const minFin = parseHoraMinutos(horaFin);
    if (minInicio === null || minFin === null) {
      return { error: "Formato de hora inválido. Use 'HH:mm' (00:00 a 23:59)." };
    }

    // Ajuste automático para turnos nocturnos que cruzan medianoche
    let diffMin = minFin - minInicio;
    if (diffMin < 0) diffMin += 1440;
    if (diffMin === 0) {
      return { error: "La duración del turno debe ser mayor a 0 minutos." };
    }

    const horasExactas = diffMin / 60;
    const cajasPorHora = Number((cajas / horasExactas).toFixed(2));

    return {
      cajas,
      horasEfectivas: Number(horasExactas.toFixed(2)),
      cajasPorHora,
      meta: META_CAJAS_HORA,
      cumpleMeta: cajasPorHora >= META_CAJAS_HORA,
    };
  }

  if (nombre === "consultar_estado_rampa") {
    const clave = String(args.rampa ?? "").trim().toLowerCase();
    if (!clave || !Object.prototype.hasOwnProperty.call(DATOS_RAMPAS, clave)) {
      return {
        error: `Rampa no encontrada: '${args.rampa}'. Disponibles: Rampa 1, Rampa 2, Rampa 3.`,
      };
    }
    return { rampa: clave.toUpperCase(), ...DATOS_RAMPAS[clave] };
  }

  return { error: `Herramienta desconocida: ${nombre}` };
}

/**
 * Manejador JSON-RPC 2.0 (estructura de métodos usada en MCP).
 */
function manejarSolicitudRPC(request) {
  const id = request && Object.prototype.hasOwnProperty.call(request, "id") ? request.id : null;

  if (!request || request.jsonrpc !== "2.0" || typeof request.method !== "string") {
    return { jsonrpc: "2.0", id, error: { code: -32600, message: "Invalid Request" } };
  }

  if (request.method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: HERRAMIENTAS } };
  }

  if (request.method === "tools/call") {
    const params = request.params || {};
    const resultado = ejecutarHerramienta(params.name, params.arguments);

    if (resultado.error) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: resultado.error },
      };
    }

    return {
      jsonrpc: "2.0",
      id,
      result: {
        content: [{ type: "text", text: JSON.stringify(resultado) }],
      },
    };
  }

  return { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } };
}

/**
 * Orquestador tipo ReAct (Discovery -> Plan -> Tool Call -> Observation -> Respuesta).
 * En producción, el paso 'Plan' es ejecutado por un LLM con function calling.
 */
function ejecutarAgente(consultaUsuario) {
  console.log("=".repeat(72));
  console.log("USUARIO:", consultaUsuario);

  // 1. Discovery de herramientas disponibles vía RPC
  const listado = manejarSolicitudRPC({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
  const nombres = listado.result.tools.map((t) => t.name);
  console.log("AGENTE (tools/list):", nombres.join(", "));

  // 2. Planificación determinista (reemplazable por LLM router)
  const texto = consultaUsuario.toLowerCase();
  let toolCall = null;

  const matchRampa = texto.match(/rampa\s*(\d+)/);
  const matchHoras = texto.match(/(\d{1,2}:\d{2}).*?(\d{1,2}:\d{2})/);
  const matchCajas = texto.match(/(\d+)\s*cajas/);

  if (matchRampa) {
    toolCall = {
      name: "consultar_estado_rampa",
      arguments: { rampa: `Rampa ${matchRampa[1]}` },
    };
  } else if (matchCajas && matchHoras) {
    toolCall = {
      name: "calcular_productividad_turno",
      arguments: {
        cajas: Number(matchCajas[1]),
        horaInicio: matchHoras[1],
        horaFin: matchHoras[2],
      },
    };
  }

  if (!toolCall) {
    console.log("AGENTE (fallback): No hay herramienta aplicable; se evita inventar datos.\n");
    return;
  }

  console.log("AGENTE (tools/call):", JSON.stringify(toolCall));

  // 3. Ejecución controlada a través del servidor RPC
  const respuestaRPC = manejarSolicitudRPC({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: toolCall,
  });

  if (respuestaRPC.error) {
    console.log("OBSERVACION (error):", respuestaRPC.error.message, "\n");
    return;
  }

  const observacion = JSON.parse(respuestaRPC.result.content[0].text);
  console.log("OBSERVACION:", JSON.stringify(observacion, null, 2));

  // 4. Respuesta final grounded en la salida de la herramienta
  if (toolCall.name === "consultar_estado_rampa") {
    console.log(
      `RESPUESTA FINAL: ${observacion.rampa} está ${observacion.estado} ` +
        `(${observacion.operacion}, avance ${observacion.avancePct}%).\n`
    );
  } else {
    const estadoMeta = observacion.cumpleMeta ? "CUMPLE" : "BAJO META";
    console.log(
      `RESPUESTA FINAL: ${observacion.cajasPorHora} cajas/hora en ${observacion.horasEfectivas} h ` +
        `(meta: ${observacion.meta}) -> ${estadoMeta}.\n`
    );
  }
}

function main() {
  ejecutarAgente("¿Cuál es el estado actual de la Rampa 3?");
  ejecutarAgente("Procesamos 540 cajas entre 22:30 y 01:30, ¿cumplimos meta?");
  ejecutarAgente("¿Cómo estará el clima mañana?");
}

main();
