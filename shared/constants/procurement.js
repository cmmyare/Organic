export const charge_operations = ['Add', 'Deduct'];
export const charge_methods = ['Manual', 'Fixed', 'Percentage'];
export const supplier_types = ['Farmer', 'Wholesaler', 'Distributor', 'Fisherman', 'Other'];
export const purchase_statuses = ['Draft', 'Ordered', 'Partially Received', 'Received', 'Cancelled'];

export function valid_code(value, labels) {
  return (typeof value === 'number' || (typeof value === 'string' && /^\d$/.test(value))) &&
    Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) < labels.length;
}

