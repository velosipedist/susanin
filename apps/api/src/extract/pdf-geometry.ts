import { OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';

/** A filled path's bounding box in absolute page coordinates. */
export type Rect = { x: number; y: number; w: number; h: number };

/**
 * Collects every filled path's bounding box from the content stream. pdf-lib and
 * most producers emit a constructPath carrying [paintOp, path, minMax]; the local
 * box is transformed by the accumulated CTM into page coordinates. Callers filter
 * by orientation: the Brief's underlines are wide and thin, the Syllabus's column
 * rulings are tall and thin.
 */
export function filledPathBoxes(ops: { fnArray: number[]; argsArray: unknown[] }): Rect[] {
	const boxes: Rect[] = [];
	let ctm: number[] = [1, 0, 0, 1, 0, 0];
	const stack: number[][] = [];
	const fillOps = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke]);

	for (let index = 0; index < ops.fnArray.length; index += 1) {
		const fn = ops.fnArray[index];
		const args = ops.argsArray[index] as number[] | number[][] | undefined;
		if (fn === OPS.save) {
			stack.push([...ctm]);
		} else if (fn === OPS.restore) {
			ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0];
		} else if (fn === OPS.transform) {
			ctm = multiplyMatrices(ctm, args as number[]);
		} else if (fn === OPS.constructPath && Array.isArray(args)) {
			const paint = args[0] as number;
			// pdfjs passes minMax as a plain array or a Float32Array.
			const minMax = args[2] as ArrayLike<number> | undefined;
			if (!fillOps.has(paint) || !minMax || minMax.length < 4) continue;
			const box = transformBox(minMax, ctm);
			boxes.push({ x: box.minX, y: box.minY, w: box.maxX - box.minX, h: box.maxY - box.minY });
		}
	}
	return boxes;
}

/** Concatenates two affine matrices: the argument is applied to the point first. */
export function multiplyMatrices(left: number[], right: number[]): number[] {
	const [a1, b1, c1, d1, e1, f1] = left;
	const [a2, b2, c2, d2, e2, f2] = right;
	return [
		a1 * a2 + c1 * b2,
		b1 * a2 + d1 * b2,
		a1 * c2 + c1 * d2,
		b1 * c2 + d1 * d2,
		a1 * e2 + c1 * f2 + e1,
		b1 * e2 + d1 * f2 + f1
	];
}

/** Transforms a local [minX, minY, maxX, maxY] box by the CTM into page coordinates. */
export function transformBox(
	minMax: ArrayLike<number>,
	ctm: number[]
): { minX: number; minY: number; maxX: number; maxY: number } {
	const [a, b, c, d, e, f] = ctm;
	const corners = [
		[minMax[0], minMax[1]],
		[minMax[2], minMax[1]],
		[minMax[0], minMax[3]],
		[minMax[2], minMax[3]]
	];
	const xs = corners.map(([x, y]) => a * x + c * y + e);
	const ys = corners.map(([x, y]) => b * x + d * y + f);
	return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}
