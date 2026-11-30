import { useEffect, useState } from 'react';
import { calculateOrderTotal } from '../../backend/src/services/billing.js';

interface OrderItem {
  id: string;
  amount: number;
  noteHtml: string;
}

export function OrderDashboard() {
  const [orders, setOrders] = useState<OrderItem[]>([]);
  const [selectedTotal, setSelectedTotal] = useState<number>(0);

  useEffect(() => {
    // Hardcoded localhost backend URL + direct fetch inside visual component
    fetch('http://localhost:3000/api/orders')
      .then((res) => res.json())
      .then((data: OrderItem[]) => {
        setOrders(data);
        if (data[0]) {
          setSelectedTotal(calculateOrderTotal(data[0].amount, 'pro', 'US'));
        }
      });
  }, []);

  return (
    <main>
      <h1>Orders ({selectedTotal})</h1>
      {orders.map((order) => (
        <article key={order.id}>
          <div dangerouslySetInnerHTML={{ __html: order.noteHtml }} />
        </article>
      ))}
    </main>
  );
}
